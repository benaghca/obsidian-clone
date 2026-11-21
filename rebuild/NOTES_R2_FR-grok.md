# R2 FR: file recovery snapshots

File recovery is a core plugin, on by default, like Obsidian's. A successful save of a markdown note can keep the text that save replaced. The command "File recovery: Open saved snapshots" lists those snapshots, diffs one against the current note, and can copy it or put it back. Nothing is written inside the vault. Grove was not launched, and no Grove window was opened.

## When a snapshot is taken

`write_note` and `create_note` finish the vault write first. The command clones the app config dir under a short read lock, runs the write on the existing write queue, and only then queues snapshot work. `submit` sends a job to a background thread named `file-recovery` and returns. The save's `Ok` does not wait on that thread. If the worker fails, it logs `file recovery: …` and the save result stays `Ok`.

The basis is the previous editor text: a leading BOM stripped, CR and CRLF turned into LF. A new file has no previous text, so the basis is the text just written. The first successful save of a note that already existed therefore keeps the text from before that save, which is the copy a select-all-delete would wipe.

A snapshot is skipped when any of these is true:

- The plugin is off (`file-recovery: false` in `.grove/core-plugins.json`). Missing key means on.
- The path is not an eligible `.md` note. Hidden components (`.trash`, `.grove`, `.obsidian`, `.git`), `..`, a leading slash, a backslash, and a path longer than 1024 bytes are out. Canvas, base, and drawing files are out. The markdown check is local to this module; `index.rs` is not called.
- The basis is larger than 1 MiB.
- The newest snapshot of that note is younger than the interval. A timestamp exactly one interval old is kept as a new snapshot (`now - newest < interval` skips; equal does not).
- The newest snapshot's text is already the basis.

Each kept snapshot is a new file. An older file is not overwritten, so a save inside the interval cannot wipe the last good copy.

`rename_path` queues a history move after the rename succeeds, even when the plugin is off, so a rename does not orphan snapshots. `delete_path` is unchanged. Deleting a note keeps its snapshots at the old path. The internal move into `.trash/` is not a history rename.

An unloaded `set_property` does not return the note body and is not snapshotted. A property edit in a loaded note goes through the editor and then `write_note`, which is snapshotted. Cinder's on-disk history format is not read.

## Storage

Under the app config dir, never inside the vault:

```text
file-recovery/<vault-name>-<fnv64hex>/notes/<vault-relative path>/<unix-ms>.snap
```

`<vault-name>` is up to 40 folder-name characters, with anything that is not ASCII alphanumeric, `-`, or `_` replaced by `_`. The hash is FNV-1a 64 of the vault path string (offset `0xcbf29ce484222325`, prime `0x100000001b3`). Each `.snap` is raw UTF-8 with no header. The id is the millisecond timestamp passed to `record` (the worker uses `now_ms()`). A colliding id is bumped by one rather than overwriting.

Policy is read in the worker from the vault's `.grove/core-plugins.json` and `.grove/file-recovery.json`. Interval is minutes, 1–60, default 5. Retention is days, 1–365, default 7. A non-integer or an out-of-range number is ignored and the default is used. A missing file, a read error, or a `.grove` that is a symlink uses the defaults (plugin on).

Prune runs when a snapshot is recorded and when the list is opened. Age: delete snapshots whose id is strictly older than `now - retention`. There is no "keep the newest forever". Size: after that, delete the oldest files until the vault's snapshots are at most 64 MiB. Size is the file's byte length. One note is capped at 1 MiB, which is under the total cap, so one snapshot cannot by itself exceed 64 MiB.

Rename moves the note's directory, and a folder rename moves every note under that prefix. If the destination already has history, the two directories are merged and a colliding id is left on the destination. Symlink entries are skipped rather than followed.

A history root, a path component, or a snapshot file that is a symlink is refused. Paths are checked with `symlink_metadata`. Nothing is canonicalized, and a symlink is not removed as if it were a directory. A history path that is lexically inside the vault is refused. Clear of a symlink root does not delete the target.

List, read, and clear are read commands. They are not on the vault write queue. They take a short lock only to copy `config_dir` and the vault root, then do their I/O off `AppState`.

## Privacy and disk

A snapshot is the note's previous text, stored outside the vault, under Grove's app config directory. It is not part of the vault, so it is not what a vault copy or a vault sync would carry. Defaults keep it for 7 days and keep one vault under 64 MiB. Turning the plugin off stops new snapshots and hides the command; snapshots already on disk stay until Clear history, which deletes every snapshot for that vault and does not change notes. Tests use history directories only under `/tmp`. Chris's config directory and real vaults were not used.

## Restore

The modal lists files (the active note when it has snapshots, otherwise the first name), then that note's snapshots newest first. Deleted notes stay in the list, labeled "path (deleted)", and compare against empty current text when the file is gone. The diff is snapshot to current: a line only in the snapshot is a deletion, a line only in the current note is an addition. Copy puts the snapshot text on the clipboard. A note over 200,000 characters or 8,000 lines says it is too large to compare and can still be copied or restored.

Restore of a note that still exists opens it and replaces the editor text in one change, without `userEvent: "external"`, so the editor can undo it and the normal save runs. If the text is already the same, the editor is not touched. A missing file is created with `createNote` and then opened. If opening an existing file fails, nothing else writes the snapshot over it.

Settings → File recovery (shown only while the plugin is on): Snapshot interval (1–60, default 5), History length (1–365, default 7), View, and Clear history. Clear asks "Delete every saved snapshot for this vault? This cannot be undone." The command is `file-recovery:open`. Hotkeys stay suspended while the modal is open. The modal's CSS is only under `.mod-file-recovery`.

The browser mock keeps the same rules in memory, including the plugin switch and the interval and retention ranges. Sample-vault startup files are not snapshotted. A delete in the mock leaves snapshots in place.

## Tests

Rust, `cargo test --offline --manifest-path rebuild/app/src-tauri/Cargo.toml`: 224 passed, 0 failed, 6 ignored. The new cases cover interval throttling (including a later save of the same text), age pruning (an id exactly at the cutoff stays), the 64 MiB-style size cap dropping the oldest, rename of a note and a folder with a merge, delete keeping snapshots outside the vault, symlink refusal and refusal of a history path inside the vault, a failing snapshot leaving the save `Ok`, clear refusing a symlink root, policy reads (and a symlinked `.grove` not followed), `write_note` reporting the replaced editor text (CRLF and BOM), a snapshot landing off the caller and not in the vault, and a note over the per-note cap being skipped. `save_rename_and_flush_round_trip_through_ipc` still passes: that smoke config dir sits inside its temp vault, confinement refuses the snapshot, and the save stays `Ok`.

Vitest covers the shared model (interval, age, size, oversize, disabled, rename merge), the restore host (editor replace, no-op when equal, create when missing, no second write if open throws), and the modal model (order, deleted label, diff direction, too-large copy/restore, empty list). The mock backend tests still pass with the three new commands.

`flock /tmp/grove-npm-test.lock npm test` in `rebuild/app` exited 0, including posttest. Vitest reported 114 files and 1707 tests, all passed. The headless browser scripts in that suite also passed. Screenshots and fixture files the suite rewrote under `rebuild/round*-shots` were restored and are not in the commit.

`index.rs`, `search.rs`, and the root Cinder tree were not edited. No new crates or packages.

## Review round 1

Codex review 1 was FAIL. All eight findings are fixed.

Restore uses one loaded record: `{ path, id, text, preview }`. Changing the file or the snapshot clears that record and disables Copy and Restore before the next read finishes. A click uses the record only when it still matches the selection, and a second click does nothing while a restore is in progress.

A restore checks the editor at commit time. If the note is dirty, a save is in flight, or the text no longer matches the preview, it asks first. The current text is written into File recovery and that write has to succeed before the editor is replaced. If the document changes again during that step, the editor is left alone. The replacement is still one undoable editor change. A missing note is still created, then opened.

History walks every ancestor with `openat` and `O_NOFOLLOW`, then reads, writes, renames, and deletes through the directory file descriptor it opened. On this kernel a directory symlink opened with `O_DIRECTORY|O_NOFOLLOW` returns `ENOTDIR`, so that error is refused the same way as `ELOOP`. A symlink at `file-recovery`, at `notes`, or on a rename source is not followed. Tests plant sentinel files in the target and check they stay byte for byte.

A save of an existing note keeps the text it replaced the first time, and that copy does not start the interval. The text just written is the periodic capture. The first time a note has no periodic clock, that text is written immediately, so closing the app after one save still has it. Further saves inside the interval replace one pending copy. When the interval elapses, or the app opens the vault again and maintenance runs, the pending copy becomes a snapshot. Intermediate texts from the same window are not kept.

The vault writer no longer turns CR/CRLF into LF for recovery. It enqueues at most the new text and, when it differs and fits, the replaced text. A note over 2 MiB raw is not queued. The plugin being off queues nothing. The queue holds 32 events. Another save of the same note replaces the one already waiting, and it does not cross a rename or a clear. Rename and clear are not dropped to make room. The worker skips the global prune on a throttled save. Age, size, and the entry cap run when the vault opens, on a 30 second cadence, and when the list is read. Recording being off still expires old snapshots.

Each snapshot counts its bytes plus 4 KiB, and one vault keeps at most 2,048 snapshots. The list command returns one page of notes (default 40, at most 100) and, when a path is set, one page of that note's revisions (default 30, at most 100). The modal asks for the next page with Show more.

The line diff refuses a trace that would pass 8 MiB, which includes two disjoint 4,000-line notes, and says the note is too large to compare. A comparison inside that budget but over 64 KiB runs in a module worker. `worker-src` is `'self'` in the release CSP and the dev CSP so that worker can load. `child-src` stays `'none'`. An unloaded note is previewed with a read that stops at 200,000 bytes and does not send the rest.

Save, rename, and clear history events are pushed from the vault writer before its reply. Clear's reply waits until the history worker has applied that clear, so a save already accepted cannot recreate history afterwards. A save accepted after the clear still records.

## How review round 1 was run

Commands started one at a time through `heavy`. No Grove window was opened.

- `heavy cargo test --offline --lib history::` in `rebuild/app/src-tauri`: 18 passed.
- `heavy cargo test --offline` in `rebuild/app/src-tauri`: 230 passed, 0 failed, 6 ignored.
- `heavy ./node_modules/.bin/vitest run src/fileRecovery` in `rebuild/app`: 4 files, 24 tests passed.
- `heavy ./node_modules/.bin/tsc --noEmit --pretty false` in `rebuild/app`: exit 0.
- `heavy npm test` in `rebuild/app`: the first run stopped in `scripts/test-friction.mjs` on sidebar long tasks. The rerun passed vitest (115 files, 1715 tests) and the browser scripts, then `posttest`'s `scripts/test-bases-kanban-move.mjs` missed `maxEvent <= 1` by 0.2 ms (`handlerMaxMs` 1.2) during a 10,000-card drag. `heavy node scripts/test-bases-kanban-move.mjs` alone then passed (`handlerMaxMs` 0.9). Screenshot and fixture files the suite rewrote under `rebuild/round*-shots` were restored and are not in the commit.

`index.rs`, `search.rs`, and the link-index refresh path were not edited. No new crates or packages.

## Review round 2

Codex review 2 was FAIL. All seven findings are fixed.

A restore remembers that the note was dirty or saving when it started. Flushing that save does not drop the question, and the text that would be replaced is written as a real snapshot before the editor changes, including a clean note. If the text changes while the in-flight save settles, or while that snapshot is taken, the restore stops. The replacement is one CodeMirror history island, so one undo returns to the text from before the restore.

The restore save carries the disk version it captured: mtime, size, device, and inode. A different file is left in place. When its text fits in 1 MiB it is snapshotted, the editor shows that file, and the question is asked once more. A second mismatch, or a file that could not be kept, stops the restore. Ordinary saves still call `write_note` with no expected version.

Policy JSON is read once and cached before the vault write lock. On the writer, a save only checks that cache. A miss still enqueues, and the worker reads the files. Bodies replaced by coalescing are moved aside and dropped after the history mutex is released.

Prune counts numbered snapshots and pending bodies, including directories whose names start with a dot. A pending copy expires from its capture time. A clock and an empty directory go away when the note has no snapshot and no pending body. Maintenance uses a deadline that a wake does not move. Admitting a snapshot also prunes, on that record's clock. Live clocks are not charged as 4 KiB entries, and the recovery list still skips dot names.

A rename onto history that already has the same snapshot id keeps both texts: the source is written under a fresh id. Two different pending bodies are both kept. The destination pending becomes a snapshot first, then the source pending replaces it. Source entries are removed only after that merge succeeds.

One restore stays in force across a selection change and after the dialog closes, until that restore finishes. List, read, preview, clear, preserve, and the new version command take the vault that opened the dialog and refuse a different open vault. The editor is replaced only while that vault is still the one on screen.

History and the note preview open with `O_NONBLOCK` and `O_NOFOLLOW`, then require a regular file. A snapshot read stops at the per-note cap before it allocates.

## How review round 2 was run

Commands started one at a time through `heavy`. No Grove window was opened.

- `heavy cargo test --offline --lib history::` in `rebuild/app/src-tauri`: 25 passed.
- `heavy cargo test --offline` in `rebuild/app/src-tauri`: 237 passed, 0 failed, 6 ignored.
- `heavy ./node_modules/.bin/vitest run src/fileRecovery` in `rebuild/app`: 4 files, 33 tests passed.
- `heavy ./node_modules/.bin/tsc --noEmit --pretty false` in `rebuild/app`: exit 0.
- `heavy npm test` in `rebuild/app`: the first run stopped in vitest. Ordinary saves were passing an extra `undefined` into `writeNote`, so 21 assertions in `saveBarrier`, `saveBoundary`, and `saveLoss` failed. The call now omits that argument unless a restore save has a disk version. The rerun exited 0. Vitest reported 115 files and 1724 tests, all passed, and the headless browser scripts and posttest passed. Screenshot and fixture files the suite rewrote under `rebuild/round*-shots` were restored and are not in the commit.

`index.rs`, `search.rs`, and the link-index refresh path were not edited. No new crates or packages.

## Review round 3

Codex review 3 was FAIL. All ten findings are fixed.

A restore reads the note's text and identity from one descriptor. When that text differs from the editor, the preview, and the snapshot, the user confirms and the disk text is preserved before the snapshot is published. The publish exchanges the new file with the one on disk and unlinks the displaced inode only after that text is already approved or has been preserved. A missing note is created with a no-replace publish, so a file that appears in the gap stays where it is.

The restore is bound to the editor text and generation it saw, and dispatch rechecks that pair before the write. A conflict clears the dirty flag and the save timers only for that same generation. An edit that arrived during the lookup or the conflicting save stays dirty, and the next save of that newer text is an ordinary write.

The disk-version guard stays on the slot until the conditional write succeeds or the restore aborts. A failed write retries with the same expected identity. A sealed vault and a backend mismatch persist the guard and replay it. After a successful conditional write, a newer edit keeps the guard for the follow-up save.

Policy is refreshed when a vault is installed and when `core-plugins.json` or `file-recovery.json` is written. A save checks the cache. The writer rejects an oversized previous body by length before it compares the text. Admission updates a ledger and leaves the history walk to maintenance. The worker runs maintenance between queued items when the deadline is due, and an early wake leaves that deadline in place. A pending body expires by its capture time before promotion, and the snapshot id is that capture time.

A note renamed into a hidden folder stays listed. Path parts that start with `~` or `.` are encoded, and collection decodes them. A directory whose name looks like a temp file is still walked and counted toward the cap. Classification uses a metadata-only handle, so a fifo or a device node stays closed. Ordinary symlinked history ancestors stay rejected.

Merging a pending history promotes the destination body under its own capture time, then copies the source capture time, due time, and the later interval clock with the source body.

Restore reads, the expected write, and a missing-note create send the vault that opened the dialog, and the backend checks that identity when it runs. After an await, the page and the editor are checked again. Ordinary writes omit the expected version and the vault bind.

Bodies displaced by queue coalescing are returned from the queue operation and dropped after the history lock is released.

A recovery dialog that opens while a restore is still in flight hears when that flight reaches zero. Copy stays enabled. Restore stays disabled until the flight is done, and the open dialog paints again.

## How review round 3 was run

Commands started one at a time through `heavy`. No Grove window was opened.

- `heavy cargo test --offline --lib history::` in `rebuild/app/src-tauri`: 35 passed.
- `heavy cargo test --offline` in `rebuild/app/src-tauri`: 247 passed, 0 failed, 6 ignored.
- `heavy ./node_modules/.bin/vitest run src/fileRecovery src/saveEpoch.test.ts src/saveBoundary.test.ts src/saveLoss.test.ts src/saveBarrier.test.ts` in `rebuild/app`: 9 files, 109 tests passed.
- `heavy ./node_modules/.bin/tsc --noEmit --pretty false` in `rebuild/app`: exit 0.
- `heavy npm test` in `rebuild/app`: the first run stopped in `scripts/test-friction.mjs` on `enter_list_item` at 17 ms with a slowest input of 24 ms (budget 16). The rerun passed vitest (116 files, 1734 tests) and the browser scripts through `scripts/test-bases-kanban.mjs`. The graph check stayed on its known gap (p95 33.4 ms, max 33.5 ms, 63 of 181 frames over 20 ms). `scripts/test-bases-kanban-move.mjs` then stopped on the "list new note" wait. `heavy node scripts/test-bases-kanban-move.mjs` alone passed, including the column add and the 10,000-card drag (handler max 0.600 ms). The posttest scripts after that file passed through `scripts/fuzz-property-edit.mjs`. `scripts/test-bases-edge.mjs` missed its 10,000-row scroll budget once (p95 16.8 ms, max 33.2 ms, max budget 25 ms). `heavy node scripts/test-bases-edge.mjs` alone then passed (p95 16.8 ms, max 16.8 ms). Screenshot and fixture files the suite rewrote under `rebuild/round*-shots` were restored and are not in the commit.

`index.rs`, `search.rs`, and the link-index refresh path were not edited. No new crates or packages.
