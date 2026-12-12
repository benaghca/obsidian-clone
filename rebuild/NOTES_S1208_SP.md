# S1208 SP notes: seventh real-app day

Branch rebuild/s1208-sp, from local main 3f02350f. The ranked findings, with steps, are in S1208_SP_FINDINGS.md.

## How the day was run

- **App.** A debug build of this worktree with `TAURI_CONFIG='{"build":{"devUrl":"http://localhost:1460"}}'` (binary at /mnt/build/cargo/grove-s1208-sp/debug/grove). It loads this worktree's Vite on :1460, so the fixes reached the running app on reload.
- **Display.** A private headless sway (`WLR_BACKENDS=headless`), with `WAYLAND_DISPLAY` set to its own socket under /tmp/grove-s1208-sp-run, `GDK_BACKEND=wayland`, and DISPLAY unset. Nothing opened on the user's display. Sway and the app were stopped at the end.
- **Session scripts.** `scripts/rw-day/session.sh` and `in.sh` now take `ROUND=<name>` (default `rw`), which puts every path under /tmp/grove-s1208-<name>-*. This round used `ROUND=sp`.
- **Home folder.** The app now runs with `HOME` set to the scratch home, along with XDG_CONFIG/DATA/CACHE as before. Without it, the print dialog offered `~/<note>.pdf` in the real home. That first dialog was cancelled; nothing was written there.
- **Input.** RA's virtual pointer and keyboard (`scripts/ra-day/vinput.py`) on that socket, with grim screenshots in /tmp/grove-s1208-sp-shots.
- **Vault.** `scripts/sb-day-vault.mjs` now accepts any `/tmp/grove-s1208-<round>-*` directory. The day vault is `/tmp/grove-s1208-sp-vault` (2026-12-12). A pristine copy was used for the end-of-day diff.

## Fixes

1. **Export to PDF has no blank last page.**
   - Cause: Reading view is a read-only CodeMirror, and `.cm-content` has `padding-bottom: 50vh` (scroll past end, `src/editor/editor.ts`). The print rules made the whole path `height: auto`, so that padding was printed. For `Notes/Git internals.md`, which takes about half a page, it pushed the end past page 1.
   - Fix: one rule in the existing `@media print` block in `src/styles/base.css`: `.is-printing .print-target .cm-content { padding-bottom: 0 !important }`. Nothing changes outside an export.
2. **Quick-switcher recents survive a restart.**
   - `SavedWorkspace` gets an optional `recent` (newest 50). `saveLayout` writes it.
   - `restoreLayout` reads it back, keeping only strings; the switcher already skips paths that no longer exist. Recents come back even when no tab does.
   - The saved order is applied again after the restored panes are painted, because painting a pane counts as "shown" and would move that pane's note to the front.
   - Older saved layouts without the field load as before. The field lives in Grove's per-vault workspace entry in the webview's localStorage (`grove.workspace:<vault>`, `src/shell/prefs.ts`), not in the vault's `.obsidian`, so no Obsidian file changes.
3. **Manage vaults asks again after a refused path.**
   - `showManage` builds both prompts through one `ask(create, query, exact, problem)`.
   - `useVault` takes an `again` callback. When `deps.open` throws, `commitVaultSwitch` calls `warn` with that same error; for that error only, `useVault` reopens the prompt with the path and the reason (`switchProblem`) in the prompt's existing `problem` line, instead of a notice.
   - A browsed (exact) path stays exact in the reopened prompt until it is edited.
   - Every other failure (busy windows, pending saves, rollback) still gives the notice.
   - The recent-vault menu items are unchanged: they pass no `again`.

## Tests

`scripts/test-s1208-sp.mjs` (new, added to `npm test` after test-s1208-si) has three parts, run in this order:

1. **Recents.** Three notes opened with Ctrl+O (real keys), then a page reload. Ctrl+O with nothing typed must list the two non-active notes, most recent first, both before and after the reload.
2. **PDF.** It holds Export to PDF's print state (`api.printPdf` waits), switches to print media and prints with `Page.printToPDF`. A note of 12 short paragraphs (about 620px, checked) must print on 1 page, and the print state must clear afterwards.
3. **Manage vaults.**
   - Through the real menus, Create is pointed at the current vault's own path.
   - The prompt must come back with that path and "Could not create vault: already exists: <path>.", with no notice.
   - Typing ` two` clears the reason, and Enter creates and opens the new vault.

`scripts/test-s1208-si.mjs`: two of its checks expected the old notice-and-close behaviour. They now expect the prompt back with the path and the reason:
- the refused Create, which also checks there is no notice
- the browsed folder removed before Enter, which also checks that a second untouched Enter stays exact and opens nothing

### Results

Every run went through gheavy, one at a time.

- **Fixed tree:**
  - `tsc --noEmit` passes.
  - `vitest run` passes: 148 files, 2253 tests.
  - `test-s1208-sp.mjs`: 11 of 11 checks pass.
  - `test-s1208-si.mjs` passes.
- **On 3f02350f's sources:** `test-s1208-sp.mjs` (`CHECK_SOFT=1`) fails 5 checks. The four changed source files were swapped in and then put back by the script:
  - recents after the restart: `[]`
  - PDF: 2 pages, with `padding-bottom: 500px`
  - Manage vaults: the prompt is closed and the notice shows instead (3 checks)
- **The PDF check's note length.** The first SP run used 30 paragraphs. At about 1340px that is genuinely two pages, so the check failed even with the fix (padding 0px). It is now 12 paragraphs, and a check makes sure the note itself fits a page.
- **The full `npm test`** was not run this round. The shared gate was held for over an hour by other sessions' jobs.
  - The browser tests that use Manage vaults were checked by reading them: only test-r27a and test-r27f, and both look only at the menu titles.
  - The unit tests for the vault switch are inside vitest, which passed.
  - Tracked screenshots were restored after the runs (`git checkout -- rebuild/round*-shots`).

## Real-app re-checks (private sway, real input)

- **PDF:** `Notes/Git internals.md` printed to 2 pages on 3f02350f (`pdfinfo`) and 1 page after the fix. The page holds the whole note up to the footnote (d70). The app returned to the dark theme and live mode afterwards (d71).
- **Recents:**
  - Compost, Bayes rule and Deep work were opened with Ctrl+O. After a quit (window close) and relaunch, Ctrl+O lists Sourdough, Bayes rule, Compost (d66).
  - After the order fix, Compost and then Deep work were opened again, then quit and relaunch. The list is Compost, Sourdough, Bayes rule, which is the saved order (d68).
- **Manage vaults:**
  - Create at /tmp/grove-s1208-sp-nope/New comes back as a prompt with that path and "Could not create vault: parent is not a folder: …" under it (d61).
  - Ctrl+A, then typing /tmp/grove-s1208-sp-vault3, clears the reason (d62). Enter creates and opens vault3 (d63).

## Left for later

These are in S1208_SP_FINDINGS.md with steps:
- canvas file cards after a rename (SK has the fix, not yet on main)
- `|` and `#` while the `[[` menu is open (SN area; check Obsidian first)
- narrow default Bases columns
- the padding of a table row added by Enter
- a hover preview during Reading-view paging
- search's file-name sort, which is not natural

Windows-only paths were not reachable here. Date properties (RY) and the open SO/SK canvas items were only glanced at.

## Net change

- **Source:** 4 files, +54 −16.
  - `src/styles/base.css` +4
  - `src/savedLayout.ts` +5
  - `src/workspace.ts` +8 −2
  - `src/shell/vaultSwitcher.ts` +37 −14
- **Scripts:**
  - the new `test-s1208-sp.mjs` (about 120 lines)
  - the SI test update
  - the `ROUND=` session scripts and the day-vault path check
  - one `package.json` entry

## Review r1 fixes

Codex review r1 of 51a9fef6 gave FAIL with two blockers and three should-fix items. All five are fixed.

### Blockers

1. **`ROUND` is checked before any path uses it.**
   - `scripts/rw-day/session.sh` and `in.sh` refuse any `ROUND` that is not lowercase letters and digits (`^[a-z0-9]+$`, the same rule as `sb-day-vault.mjs`). They exit with code 2 before any path is built.
   - An empty or unset `ROUND` is still `rw`.
   - Tried by hand: `../x`, `a/b`, `SP` and `x y` are refused by both scripts (`session.sh down` included). `sp` and the default go on.
2. **Full `npm test`, run through the gate.**
   - Every command of `pretest`, `test` and `posttest` (136) was run one after another in one gate slot. A small runner (/tmp/grove-s1208-sp-out/suite.mjs) splits the `&&` chain, so a failure does not stop the rest.
   - 130 passed and 6 failed:
     - the four known on main: test-r27a, test-r27g, test-canvas-notes, test-math
     - `vitest run`: my runner's fault, not the code. It ran each command with plain `bash -c`, without npm's `node_modules/.bin` on PATH ("vitest: command not found"). `npx vitest run` alone, through the gate: 148 files, 2253 tests passed.
     - test-bases-card-links: a timed wait for a notice ("List embedded: a notice when the found note cannot be loaded") after about 50 earlier checks had passed. Rerun once alone through the gate, it passed. Main's merge 776407b records the same flake ("rerun passed after one flaky run").
   - So there are no new failures.

### Should-fix

1. **A refusal never vanishes.**
   - `ask()` in `vaultSwitcher.ts` returns whether the prompt opened. When it cannot open because another modal is up, the retry callback shows the reason as a notice instead.
   - Test: `api.createVault` is held, Settings is opened with Ctrl+, and the refusal is released. The notice "Could not create vault: already exists: …" must show, and no prompt.
2. **Escape after a refusal gives the keyboard back to the note.**
   - `openPrompt` takes `returnFocus` (default: the element focused when it opened), and `openFolderPrompt` passes it on.
   - `showManage` records the element focused when the first prompt opens, and every prompt reopened after a refusal returns focus there, not to the body left behind when the first prompt closed.
   - The vault name's press no longer takes focus (`mousedown` preventDefault, as menu rows already do). Before, a click on it moved focus to the body, so "return focus" could never reach the note even without a refusal.
   - Test, with real clicks and keys:
     - caret in the note → Manage vaults → Create → Escape: focus is back in the note
     - again with a refused path between: focus is back in the note
3. **The PDF check reads the PDF.** Besides the 1-page count, the test pipes the PDF through `pdftotext - -` (poppler, stdin to stdout, no files). The text must hold the note's title, its first paragraph and its last ("Paragraph 12 of a note that fills most of one page.").

### Results (gated, one at a time)

- **Fixed tree:**
  - `tsc --noEmit` passes.
  - `test-s1208-sp.mjs` passes all 17 checks.
  - `test-s1208-si.mjs` passes.
  - vitest passes 2253 of 2253.
  - The full suite is as above.
- **On 3f02350f's sources** (all six changed source files swapped in, then put back by the script): `test-s1208-sp.mjs` fails 7 of its 17 checks:
  - recents after the restart
  - the PDF page count (2 pages, 500px padding)
  - both Escape-focus checks
  - the three Manage vaults retry checks

  The notice-fallback check passes there, because 3f02350f always showed a notice.

### Real-app re-check (private headless sway, real clicks and keys)

1. In a scratch note (`Inbox/Focus probe.md`, body "body"), click at the end of the text.
2. Click the vault name, Manage vaults..., then Create new vault....
3. Type `/tmp/grove-s1208-sp-nope/Again` and press Enter. The prompt comes back with "Could not create vault: parent is not a folder: …" (r1-08).
4. Press Escape and type `XY`. The note reads `bodyXY`, with the caret after it (r1-09).

The scratch note was then deleted with Delete current file (it went to `.trash`).

**One miss seen once:** on the first Create of the session, the typed path went into the note at its caret instead of the prompt (the prompt then showed empty). I put the note back exactly with Ctrl+Z (checked against the pristine copy).
- The same flow did not repeat it in four more tries: three typed paths plus the refusal run above all landed in the prompt.
- I could not find a cause. The prompt code is not loaded lazily, and nothing in the menu hands focus back.
- What the fix changed: with the vault name keeping focus, a key typed before the prompt takes focus now reaches the note. Before, it went to the body and was lost. This matches the other prompts that open from menus, such as file menu → Rename.

Worth watching in the next real-app day.

### Net change for r1

- **Source:**
  - `src/shell/vaultSwitcher.ts` +16 −4
  - `src/shell/prompt.ts` +3 −1
  - `src/shell/folderPrompt.ts` +3
- **Scripts:**
  - `scripts/rw-day/session.sh` +3
  - `scripts/rw-day/in.sh` +3
  - `scripts/test-s1208-sp.mjs` +53 −5

## Review r2 fixes

Codex review r2 of 5faf2975 gave FAIL with one blocker, two should-fix items and a nit. All four are fixed.

### Blocker: the PDF check needs no pdftotext

- **New reader.** `scripts/pdf-text.mjs` is a small plain-Node reader (only `node:zlib`) for the text a PDF shows:
  - It inflates the Flate streams and reads each font's ToUnicode CMap (bfchar and bfrange).
  - It follows the `Tf` font changes through the page resources and decodes the `Tj`/`TJ` strings.
  - `squash()` applies NFKC (Cairo writes "ff" as the ligature ﬀ) and removes whitespace, so text is compared without the spacing between strings.
- **Tried by hand** on both real-app PDFs (WebKit/Cairo): it reads the whole note, the footnote included.
- **In the test:**
  - `test-s1208-sp.mjs` uses it instead of `pdftotext`; nothing outside the repo is called now.
  - A reader error becomes a failed check, not a thrown error, so the later SP checks always run.
- **Negative control.** The same check is run on a second PDF, printed with the note's lines hidden (`visibility: hidden` on `.print-target .cm-content`). That PDF must be one page and must not hold the paragraphs. So the content check is shown to fail on an empty page.

### Should-fix 1: focus follows the note the user clicked while waiting

- **Retry target.** When a refusal reopens the prompt, `ask()` records what has focus at that moment, if it is not the body. That is the note the user clicked while the request ran. Otherwise it keeps the earlier target.
- **Fallback.** `openPrompt` takes `fallbackFocus`, passed on by `openFolderPrompt`. On close, if the element focus would go back to is gone or hidden (no client rects), focus goes to the fallback instead of the body. A prompt opened from the body still returns to the body. For Manage vaults, the fallback is the active pane's note editor when the active tab is a note.
- **Test, with real clicks and keys:**
  - Notes A and B are side by side, through the command palette's Split right and Ctrl+O.
  - Caret in A, then Manage vaults → Create on the current vault's path (the request is held), then Enter.
  - While it is pending, a click into B; then the request is released.
  - The prompt comes back; Escape, then `zq`. B reads `beta linezq` and A is untouched.

### Should-fix 2: the first-Create misrouting

- **What the code says.**
  - The whole path is synchronous: menu row `click` → `activate` → `closeMenu` → `showManage` → `showMenu`, then `click` → `ask` → `openFolderPrompt` → `openPrompt`, which mounts and focuses its input (`setQuery`) in the same call.
  - While a menu is open, its window keydown handler takes every key.
  - So the only way a key reaches the note is for the note to hold focus when no menu and no prompt has it.
- **What r1 changed.** r1's `mousedown` preventDefault on the vault name kept the note focused from the press through to the prompt. On 3f02350f the press moved focus to the body, so any stray key was lost rather than written.
- **Cause.** I could not reproduce the miss, so I cannot name its exact cause. The note-edit risk itself came from this round's change, so it is removed:
  - The vault name no longer prevents the default press. Focus leaves the note as on 3f02350f.
  - Its `mousedown` records `document.activeElement` (still the note at that moment), and Manage vaults' prompts give focus back to that.
  - So Escape still returns to the note, and an early key can never edit it.
- **Test.**
  - After the press on the vault name, the note does not have the keyboard.
  - Keys typed at once after choosing Create are in the prompt (`xk`), and the note's text is unchanged.
- **First-use real-app checks** (private headless sway, the app relaunched before each try, a scratch note `Inbox/First use probe.md`):
  1. Three tries: caret at the end of the note, then the vault name → Manage vaults... → Create new vault..., then the path typed with no pause after the click.
     - Each time the prompt held the whole path (r2-first-1..3) and the file was unchanged.
     - Escape then `K` put the K at the note's caret, and Backspace removed it each time.
  2. The first miss's setup: caret inside a `[[Sourdough]]` link, typing at once.
     - The prompt held `/tmp/grove-s1208-sp-nope/L2` (r2-link-prompt2), and the note was unchanged.
     - After Escape the caret was back inside the link: a `Q` landed in `[[SourdoughQ]]` and was removed.
  3. Keys typed right after pressing the vault name (`zz`, with the menu open): the note was unchanged.

  One earlier try clicked the link itself and opened Sourdough instead. Sourdough's file was checked against the pristine copy: unchanged. The scratch note was deleted with Delete current file.

### Nit

The competing-modal check now asserts that the one modal open is Settings (`.modal.mod-settings[aria-label=Settings]`, and only one `.modal-container`). It also asserts that the notice can be seen: it has a size, it is inside the viewport, it is visible and opaque, and `elementFromPoint` at its centre is the notice. The notice layer (z-index 150) is above Settings (50).

### Results (gated, one at a time; sources restored before the commit)

- **Fixed tree:**
  - `tsc --noEmit` passes.
  - `test-s1208-sp.mjs` passes all 24 checks.
  - `test-s1208-si.mjs` passes.
- **Full suite:** all 136 `pretest`/`test`/`posttest` commands, split as in r1. The runner now gives each command npm's `node_modules/.bin` on PATH.
  - 132 passed. vitest and test-bases-card-links passed this time.
  - 4 failed, and these are only the four known on main: test-r27a, test-r27g, test-canvas-notes, test-math.
- **PDF checks on Chromium's own PDF:**
  - The note PDF reads through to "…Paragraph 12 of a note that fills most of one page."
  - The PDF with the lines hidden is 1 page, and its text is only the title ("Fills a page").
- **On 3f02350f's sources** (six source files swapped in, then put back by the script): `test-s1208-sp.mjs` fails 9 of 24 checks:
  - recents after the restart
  - the PDF page count, and the blank-page control's page count, both 2 pages
  - both Escape-focus checks
  - the four Manage vaults retry checks

  The new A-then-B and early-key checks pass there. On 3f02350f a refusal never reopens a prompt, and the press on the vault name already moved focus off the note.

### Net change for r2

- **Source:**
  - `src/shell/vaultSwitcher.ts` +21 −12
  - `src/shell/prompt.ts` +7 −1
  - `src/shell/folderPrompt.ts` +3
- **Scripts:**
  - new `scripts/pdf-text.mjs` (112 lines)
  - `scripts/test-s1208-sp.mjs` (blank-page control, A-then-B, early keys, the Settings and notice checks)
