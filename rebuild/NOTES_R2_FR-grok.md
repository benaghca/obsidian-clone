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
