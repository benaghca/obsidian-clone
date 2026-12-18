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
  - the four Manage vaults retry checks: the original three, plus the A-then-B block's "the refusal asks again"

  The A-then-B block's other checks pass there, and so does the early-key check (clarified in review r3):
  - "notes A and B are side by side" and "the Create request is pending" are setup checks.
  - The final typing check ("the keys go to note B") passes trivially: with no prompt reopened, B keeps the focus the click gave it.
  - The early-key check passes because on 3f02350f the press on the vault name already moved focus off the note.

### Net change for r2

- **Source:**
  - `src/shell/vaultSwitcher.ts` +21 −12
  - `src/shell/prompt.ts` +7 −1
  - `src/shell/folderPrompt.ts` +3
- **Scripts:**
  - new `scripts/pdf-text.mjs` (112 lines)
  - `scripts/test-s1208-sp.mjs` (blank-page control, A-then-B, early keys, the Settings and notice checks)

## Review r3 fixes

Codex review r3 of 40c36684 gave FAIL with two blockers, two should-fix items and a nit. All five are fixed.

### Blocker 1: an unreadable PDF no longer stops the vault checks

- **Deferred results.** The PDF part of `test-s1208-sp.mjs` now puts its results in a list instead of calling `check` at once. A reader error, a rejected `Page.printToPDF` and a failed content check each become an entry in that list. The list is reported with `check` only at the very end, after every vault and focus check has run.
- **Cleanup.** The export and the print run inside `try … finally`. `finally` removes the blank-control element, releases the held print (`window.__release`) and resets the emulated media, so a failure part-way leaves no print state behind. "The print state is cleared after the export" is still checked.
- **Dumps.** With `SP_PDF_DUMP=<dir>` set, the test writes each PDF it reads to `<dir>/note.pdf` and `<dir>/blank.pdf`, so a reader failure can be looked at by hand.

### Blocker 2: a malformed PDF cannot hang the reader, and nothing unreadable is dropped silently

`scripts/pdf-text.mjs` is rewritten. Anything it cannot read for certain throws a `PdfError` naming the object, instead of being guessed at or skipped:
- **Every object needs its `endobj`.** The scanner always moves past the object it just read, so it always makes progress. A file cut inside an object fails with "object N has no endobj".
- **Lengths.** `/Length` is read as a whole token: `/Length 123` directly, or `/Length 123 0 R` as a reference. References are resolved after all objects are read, so `123 0 R` is no longer read as 12. A length that runs past the end of the file, or one not followed by `endstream`, fails.
- **Filters.** Only an unfiltered stream or `FlateDecode` is accepted. A stream that does not inflate fails, where before it was replaced by an empty stream. Object streams (`/Type /ObjStm`) fail as unsupported.
- **Fonts.** A ToUnicode CMap must have a single code width. A code with no Unicode mapping fails.
- **Self-checks.** The test builds small PDFs by hand and runs the reader on them first. Each broken case must fail within 2 s, and all of them fail in 0–2 ms:
  - a `/Length` past the end of the file
  - a file cut inside an object
  - a Flate stream that does not inflate
  - an unmapped code
  - an object stream

### Should-fix 1: the negative control proves the reader works, and only drawn text counts

- **What the reader counts.** It reads only what each page draws:
  - Each `/Type /Page` is read through its own `/Contents` (a reference or an array) and its own `/Resources`. Inherited resources are rejected as unsupported.
  - Fonts come from those resources. A `Tf` naming a font not in them fails.
  - Form XObjects count only when the page draws them with `Do`, read with the form's own resources, nested at most 8 deep.
  - Text in rendering mode 3 or 7 (invisible) is skipped. `q`/`Q` save and restore that state.
- **Self-checks of this:**
  - a page's plain text is read ("Hello")
  - invisible text is not counted
  - a form the page never draws is not counted
  - a form drawn with `Do` is counted
  - a multi-digit indirect `/Length` reads the whole stream
- **The control.** The blank-control PDF must pass all of these:
  - it reads with no error
  - it is one page
  - it holds the title ("Fills a page") as a positive marker
  - it holds neither the first nor the last paragraph

  A reader that fails, or reads nothing, therefore fails the control.

### Should-fix 2: a return target removed before the retry still falls back to the active note

- **Cause.** `openPrompt` used to swap an explicit `returnFocus` that had left the page for `document.activeElement`. If A's editor was removed while Create was pending, that was the body. The close handler then treated the prompt as opened from the page, so Escape left focus nowhere.
- **Target kept.** `src/shell/prompt.ts` now keeps an explicit `returnFocus` as given, even if it is detached. "Opened from the page" means only that no target was given and the body had focus.
- **`focusInto` on close.** It focuses an element only if it is connected, has client rects and has computed `visibility: visible`, then confirms that focus actually landed there. The target is tried first. If it cannot take focus, the fallback is tried through the same test, so a hidden or detached fallback is never "focused" either.
- **Regression case, with real clicks and keys:**
  - Caret in note A (alone in its pane), Manage vaults → Create on the current vault's path (held), Enter.
  - A's tab is closed with its close button, which removes A's editor. Then a click on the vault name and Escape, which leave the body focused with B's pane active.
  - The request is released and the prompt asks again. Escape, then `rm`: B reads `beta linezqrm`.
- **`visibility: hidden`, checked directly on `openPrompt`:**
  - a target hidden this way hands Escape's focus to the fallback
  - a hidden fallback is not focused either
  - a prompt opened with nothing focused stays on the body
- `vaultSwitcher.ts` and `folderPrompt.ts` needed no change: they already carry the detached target and pass the fallback.

### Nit

The r2 report of which new checks pass on 3f02350f is spelled out above (end of "Review r2 fixes"). The test's comment on the A-then-B block now says why the setup checks, the final typing check and the early-key check pass there too.

### Results for r3

All runs went through gheavy, one at a time.
- **Fixed tree:**
  - `tsc --noEmit` passes.
  - `test-s1208-sp.mjs` passes all 42 checks: the 39 from the first r3 run, plus the three `visibility: hidden` checks added after it.
  - `test-s1208-si.mjs` passes.
- **The deferral, shown by accident.** In one run the dump folder for `SP_PDF_DUMP` did not exist, so writing the PDF threw. The PDF part then failed, as one deferred result reported at the end, and the other 37 checks all ran and passed. The dump now creates its folder, and a failed dump only logs a line.
- **Reader on real PDFs:**
  - Chromium's (Skia) PDFs of the note and of the blank control read with no unsupported content.
  - The real-app WebKit/Cairo PDFs read too: the fixed one, and the earlier two-page one, whose page 2 reads as empty.
- **Full suite:** all 136 `pretest`/`test`/`posttest` commands, run with the r3 tree before the three `visibility: hidden` checks were added.
  - 131 passed.
  - test-r27a, test-r27g, test-canvas-notes and test-math failed; these four are known on main.
  - test-bases-card-links failed once on its timed "a notice when the found note cannot be loaded" wait, the same flake as in r1. Rerun alone, it passed.
- **On 3f02350f's sources** (six source files swapped in, then put back by the script): `test-s1208-sp.mjs` fails 12 of 42 checks:
  - recents after the restart
  - both Escape-focus checks
  - the three retry checks of the original flow
  - "the refusal asks again" in the A-then-B block, and again in the removed-target block
  - the removed-target block's "Escape gives the keyboard to the active note, B"
  - the `visibility: hidden` target check
  - the PDF page count, and the blank control (2 pages there)

  The other two `openPrompt` checks pass there too: base never focuses a hidden fallback, and a prompt opened from the body stays there.

### Net change for r3

- **Source:** `src/shell/prompt.ts` +21 −7.
- **Scripts:**
  - `scripts/pdf-text.mjs` rewritten (214 lines)
  - `scripts/test-s1208-sp.mjs`: deferred PDF results and cleanup, the reader fixtures, the removed-target case and the `openPrompt` focus checks

## Review r4 fixes

Codex review r4 of a7b822b0 gave FAIL with one blocker, three should-fix items and a nit. All five are fixed. Following the brief, the PDF reader stays narrow: it reads the PDFs Grove's export produces (Chromium/Skia in the test, WebKit/Cairo in the app), runs in a child process with a hard deadline, and fails anything else as unsupported.

### Blocker: no ToUnicode map, or any other parser bug, can hang the suite

- **Bounds checked before any range is expanded.**
  - A CMap must have one code width of 1 or 2 bytes.
  - Every bfchar and bfrange code must have that width, so every value fits in 16 bits.
  - A range must not run backwards, and its target must not run past U+FFFF.
  - An array target must list exactly one value per code.
  - Before this, equal 7-byte ends such as `<20000000000000>` parsed as 2^53. Incrementing left the value unchanged, so the loop never ended.
- **A child process with a hard deadline.** `pdfTextInChild(bytes, 5000)` runs `scripts/pdf-text.mjs` as a program in a child `node`: the PDF goes in on stdin, and `{ pages }` or `{ error }` comes back as JSON. The child is killed with SIGKILL at the deadline, and that becomes an error ("did not finish within 5000 ms (killed)"). The test reads every PDF this way: its own fixtures and Chromium's two.
- **Self-checks:**
  - the runner kills a child spinning in `for (;;) {}` at its 1 s deadline (killed after 1008 ms)
  - the huge equal-end range from the review is refused at once
  - 7-byte codes are refused
  - a 2-byte range running past U+FFFF is refused

### Should-fix 1: a stalled print setup cannot hold up the vault checks

- **Order.** The PDF phase now runs last, after every vault and focus check. Its results go in a list and are reported at the end.
- **Every step is bounded:**
  - opening the note: 10 s
  - the print handshake: Export must reach the stubbed `printPdf` within 5 s, a race inside the page, and the whole call has 10 s
  - each CDP call (`Emulation.setEmulatedMedia`, reading the print layout, hiding the note): 5 s
  - `Page.printToPDF`: 20 s
  - reading each PDF: the child's 5 s
- **Guarded.** The whole phase, the fixture's opening included, sits in `try … finally`. `finally` removes the blank-control style, releases the held print, puts the original `api.printPdf` back and resets the emulated media, each bounded and allowed to fail. The final probe of the print state is bounded and guarded too.
- **Shown with two broken copies of the test**, made by `sed` in the gated run and deleted right after:
  - Export that never starts
  - `Page.printToPDF` that never answers

  Each ended on its own, every vault check passed, and only the PDF checks failed (figures under "Results for r4").

### Should-fix 2: a narrow subset, enforced, with clipping and comments handled

The subset is listed at the top of `scripts/pdf-text.mjs`. Content streams are now tokenized properly instead of matched with regexes:
- **Comments and strings.** Comments are skipped. Literal strings are decoded in full: escapes, octal (`\110` is H), nested parentheses and line continuations.
- **Contents.** `/Contents` may be a stream, an array of streams, or a reference to an array object.
- **Operators.** Only an allowlist is accepted:
  - the text operators
  - q/Q and cm
  - colour, graphics-state and marked-content operators
  - path building and painting
  - rectangle clips

  Anything else fails as unsupported: `Do` (forms and images, so the form BBox question does not arise), inline images, `sh`, Type 3 glyph operators, and unknown operators.
- **Painting.** A string counts only if the point where it starts lies inside the current clip. The clip starts as the page's MediaBox and is narrowed by each `re W n` / `re W* n`, saved and restored with q/Q. A clip that is not a single rectangle, or one set under a rotated or skewed transform, fails as unsupported. Rendering modes 3 and 7 are skipped as before.

What Skia and Cairo write fits this subset. I checked their page content streams: direct /Contents, no forms, comments or octal escapes, and every clip a `re W* n` rectangle. The new reader gives exactly the same text as r3's on all four real PDFs:
- Chromium's note PDF and blank-control PDF
- the real app's Cairo PDFs: the earlier 2-page one, whose page 2 is empty, and the fixed 1-page one

Self-checks on hand-built PDFs:
- a comment holding `(Ghost) Tj` is skipped
- octal escapes are decoded
- array and indirect-array /Contents are read
- text in an empty clip, outside a clip rectangle, or off the MediaBox is not counted
- `Do`, a clip that is not a rectangle, and `sh` are refused at once

### Should-fix 3: a delayed refusal neither returns to a stale pane nor takes the keyboard from a typing user

`src/shell/vaultSwitcher.ts`, in `choose`:
- **Stale target.** At the start of the request it records the active pane's editor and the active path. If, when the refusal comes, nothing is focused and the active pane or note has changed, the return target becomes the active note. Before, it stayed the original editor A, which is still visible and so could take focus.
- **A user typing in a note.** While the request runs, a capture `keydown` listener notes the last text-editing key (a printable key, Backspace, Delete or Enter, without Ctrl, Alt or Meta) typed in an editor. If focus is in an editor when the refusal arrives and such a key came within the last 1.5 s, the prompt is not opened. The reason is a notice instead: "…already exists… Click here to fix the path.", which stays 12 s. Clicking it opens the prompt with the path and the reason, and Escape returns to that note. Navigation keys don't count as typing, so a click and End in another note still get the prompt back.
- **`notice()`** takes an optional `onClick`. The notice still closes on any click.
- **New real click/typing cases in `test-s1208-sp.mjs`:**
  - **A still visible.** A and B side by side again. Create from A (held), click into B, then the vault name and Escape: nothing focused, B active, A on screen. Release, then the prompt asks again. Escape, then `st`: B gets it and A is unchanged.
  - **Typing.** Create from B (held), click into A, type `ty`, release, type `pe` at once. No prompt opens, A reads `alpha linetype`, and the notice says why. Clicking the notice asks again with the same path and reason. Escape, then `d`: A reads `alpha linetyped`.

### Nit

The test's `release()` helper clears `window.__releaseCreate` before calling it. Each later wait for "pending" therefore sees only the request it started. All five releases use it.

### Results for r4

All runs went through gheavy, one at a time.
- **Fixed tree:**
  - `tsc --noEmit` passes.
  - `test-s1208-sp.mjs` passes all 62 checks.
  - `test-s1208-si.mjs` passes.
- **Full suite:** all 136 `pretest`/`test`/`posttest` commands.
  - 132 passed.
  - 4 failed, and these are only the four known on main: test-r27a, test-r27g, test-canvas-notes, test-math.
- **The two broken copies** (`CHECK_SOFT=1`, under `timeout 400`):
  - **Export never starts.** The copy ended by itself after 32 s. 58 checks passed and 5 failed: "Export to PDF ran to the print (Export never reached the print within 5000 ms)" and the four PDF checks that need a print. Every vault and focus check passed.
  - **`Page.printToPDF` never answers.** The copy ended by itself after 66 s. 59 checks passed and 3 failed: the two content checks ("Page.printToPDF did not finish within 20000 ms") and the page count. Every vault and focus check passed, and so did "the print state is cleared after the export".
- **On 3f02350f's sources** (seven source files swapped in, `notice.ts` now among them, then put back by the script): `test-s1208-sp.mjs` fails 16 of 62 checks:
  - recents after the restart
  - both Escape-focus checks
  - the three retry checks of the original flow
  - "the refusal asks again" in each of the A-then-B, removed-target and A-still-visible blocks (3)
  - the removed-target and A-still-visible typing checks
  - the typing-notice check, and asking again from the notice
  - the `visibility: hidden` target check
  - the PDF page count, and the blank control (2 pages there)

  The reader checks pass there too: the reader does not depend on the app.

### Real-app check for r4 (private headless sway, real hover, click and typing)

Run on `/tmp/grove-s1208-sp-vault`, with a snapshot taken first:
- **Setup.** Sourdough in the left pane. A scratch note made in the right pane with "New note", typed `r4 scratch line` (its title), Enter, then `body one`.
- **Refused Create.** Hover and click the vault name, then Manage vaults…, then Create new vault…. Typed the vault's own path and pressed Enter. The prompt came back at once with the path and "Could not create vault: already exists: /tmp/grove-s1208-sp-vault." under it.
- **Escape returns to the note.** Escape, then ` two`: the scratch note's file read `body one two`.
- **Keys typed straight after Enter.** The same Create again, with ` three` typed in the same input burst as Enter. The real backend refuses within milliseconds, so the prompt was back before the keys arrived, and all of ` three` went into the path field. The note still read `body one two`, and Escape closed the prompt without creating anything.
- **Not done by hand.** The cases where the refusal lands mid-typing, or after a move to another pane, need a held request. Against the real backend they cannot be timed by hand, so they are covered by the held-request browser cases above.
- **Cleanup.** The scratch note was deleted with "Delete current file" and is in `.trash`. A diff against the snapshot shows only that file in `.trash/Inbox`. Session stopped.

### Net change for r4

- **Source:**
  - `src/shell/vaultSwitcher.ts`: the stale target and the typing guard
  - `src/shell/notice.ts`: `onClick`
- **Scripts:**
  - `scripts/pdf-text.mjs`: the subset and tokenizer, the bounded CMap, `runNode` and `pdfTextInChild`, and use as a program
  - `scripts/test-s1208-sp.mjs`: the PDF phase moved last and bounded, the reader run in the child, the new reader cases, the two r4 focus cases, and `release()`

## Review r5 fixes

Codex review r5 of 3d50e225 gave FAIL with four should-fix items and a nit. All five are fixed. The reader stays narrow: this round it gets narrower, down to what the Chromium and WebKit exports actually write.

### Should-fix 1: the notice's retry works out the keyboard's way back when it is clicked

- **`retarget(from)`.** In `src/shell/vaultSwitcher.ts`, this is now shared by the refusal and the notice. The target becomes what has focus at that moment, if anything does. With nothing focused, it becomes the active note, if the active pane or note changed since `from`.
- **When it runs.** When the refusal arrives, `from` is the start of the request. When the notice is clicked, `from` is the moment the notice went up.
- **Result.** If the notice went up while typing in A, and the user then moved to B and left nothing focused, clicking the notice and pressing Escape gives the keyboard to B.
- **A click on a notice keeps focus where it was.** `notice.ts` now cancels the notice's `mousedown`, which applies to every notice; the click still fires. So "what has focus at that moment" is the user's real focus (a note, or Settings), not the page.
  - The first gated run found why this matters: clicking the notice while Settings was up moved focus out of Settings, so Escape no longer closed it, and the next click on the notice was blocked again.
- **Test (real clicks and keys):**
  - Typing in A when the refusal comes gives the notice.
  - Click into B, then the vault name, then Escape: B active, A on screen, nothing focused.
  - Click the notice, which asks again. Escape, then `k`: B gets it and A is unchanged.

### Should-fix 2: writing is tracked per note, composition included, and the retry stays until used or dismissed

- **`watchWriting()`** runs for the length of each request. It listens in the capture phase and keeps, per `.cm-editor`, the time of the last writing event and whether a composition is open. Writing events are:
  - `keydown` of a printable key, Backspace, Delete, Enter, `Process`, `Unidentified` or `Dead`, or any key while `isComposing`
  - `beforeinput`
  - `compositionstart`, `compositionupdate` and `compositionend`
- **The refusal checks the note that has focus.** It defers if that note is mid-composition, or was written in within 1.5 s. Typing in A therefore no longer defers the prompt once the user has clicked into B without typing there.
- **The retry notice stays.** `notice(lines, 0, onClick)`:
  - has no timeout and gets a close button (×, `.notice-dismiss`)
  - `onClick` returning false keeps it up

  The retry's `onClick` returns whether the prompt opened, so a click while another modal blocks it keeps the notice and its path. A refusal that arrives while Settings is up also gets this notice now, in place of the reason-only one.
- **Tests (real clicks and keys, plus CDP IME input):**
  - **Per note.** Type `cd` in A, click into B, release: the prompt asks again at once. Escape, then `m`: B gets it.
  - **Composition.** `Input.imeSetComposition` opens a composition in A. After 1.7 s, beyond the typing window, the request is released. No prompt opens, focus stays in A, and `Input.insertText` commits 日 into A. The notice is still up 12.5 s later, and its close button removes it without asking again.
  - **Settings.** With Settings up, a click on the notice keeps it, with no prompt and Settings still open. After Escape closes Settings, a click on the same notice asks again with the path, and the notice goes.

### Should-fix 3: the reader refuses paint state it cannot verify

`scripts/pdf-text.mjs` now accepts only what the two exports use, which I checked in all four real PDFs: Chromium's note and blank control, and the app's two Cairo PDFs.
- **Text.** Text objects BT … ET with Tf, Tm, Td, Tj and Tr 0 or 3. `TJ`, `'`, `"`, other text-state operators, other rendering modes, and any show or positioning operator outside BT … ET fail as unsupported. Neither export uses TJ, `'` or `"`, and neither shows text outside BT … ET.
- **Glyph positions.** Each glyph is placed at its own origin: the text matrix, moved by Td and Tm through the line matrix and advanced by the glyph's width. Widths come from `/W` and `/DW` for Type0 Identity-H fonts, and `/FirstChar` and `/Widths` for simple fonts. A glyph counts only if its origin lies inside the clip, so a string that runs out of its clip counts only the glyphs inside. Most real Tj strings are one glyph; a few hold two or three.
- **Graphics state.** `gs` must name an ExtGState in the page's resources (inline states are refused). It may set only `/Type`, `/ca`, `/CA`, `/BM /Normal` and the line-style keys `/LC /LJ /LW /ML /SA`. Fill alpha is tracked through q/Q, and text in mode 0 under any fill alpha other than 1 fails.
  - Chromium uses one state, `<</ca 1 /BM /Normal>>`.
  - Cairo also uses `/ca .4` and `/ca .102`, but only for filled rectangles. All of its text is drawn under `ca 1`, so both of its PDFs still read.
- **Other operators.** The allowlist shrinks to rg/RG, BDC/EMC, q/Q, cm, gs, paths built with m, l, c, h and re, painting with f, f* S and n, and W/W*.
- **Same text as before.** On all four real PDFs the narrowed reader gives exactly the same text as r4's.
- **New self-checks:**
  - glyph by glyph against a clip that cuts "Hello" after "Hel"
  - an opaque ExtGState is accepted
  - refused: fully transparent text (`/ca 0`), an ExtGState setting `/SMask`, TJ, Tj outside BT … ET, and rendering mode 1

### Should-fix 4: the shared browser harness cannot hang in teardown

`scripts/browser.mjs` creates the `exit` promises for Vite and Chromium as soon as they are spawned, and teardown awaits those. Before, teardown added new `once('exit')` listeners after `kill()`. A process that had already exited, such as Chromium dying mid-print, never fired them, so the test hung. This is a three-line change, and the full suite exercises it in every browser test.

It is shown with a third broken copy of the SP test, whose Chromium closes itself (CDP `Browser.close`) where it would print. The copy must still end on its own.

### Nit

- **The reader is smaller in scope.** It is limited to the fonts and paint state the fixtures use. The header lists the contract, and everything outside it is refused.
- **The first-use check now claims only what it covers.** Its comment and message say focus is sampled at two points: after the press on the vault name, and right after the click on Create returns, before any key. Keys typed from then on go to the prompt.

### Results for r5

All runs went through gheavy, one at a time.
- **Fixed tree:**
  - `tsc --noEmit` passes.
  - `test-s1208-sp.mjs` passes all 78 checks.
  - `test-s1208-si.mjs` passes.
- **Full suite:** all 136 `pretest`/`test`/`posttest` commands, with the harness and notice changes in.
  - 132 passed.
  - 4 failed, and these are only the four known on main: test-r27a, test-r27g, test-canvas-notes, test-math.
  - So every other browser test still passes with the new teardown, and every test that clicks a notice still works.
- **Three broken copies** (`CHECK_SOFT=1`, under `timeout 400`). Each ended on its own, and every vault and focus check passed in each:
  - **Export never starts.** Ended after 45 s. 74 passed and 5 failed: "Export never reached the print within 5000 ms" and the four PDF checks that need a print.
  - **`Page.printToPDF` never answers.** Ended after 80 s. 75 passed and 3 failed: the two content checks and the page count.
  - **Chromium closes itself mid-print.** Ended after 81 s, with harness teardown completing. 74 passed and 5 failed: the PDF checks, and "the print state is cleared", which can't be read from a closed browser.
- **The first gated run** failed one check only: "with Settings closed, the same notice asks again". That found the notice focus problem described under should-fix 1. The second run, above, has it fixed.
- **On 3f02350f's sources** (seven source files swapped in, then put back by the script): `test-s1208-sp.mjs` fails 24 of 78 checks. These are the r4 list plus the new r5 focus, notice and composition checks.
  - Passing there too: the reader checks, the hidden-fallback and opened-from-body checks, the setup checks, and "with Settings up, the refusal is a visible notice". Base shows a reason-only notice there.
- **The narrowed reader on all four real PDFs** gives exactly the same text as r4's: Chromium's note (503 characters) and blank control (the title only), and the app's two Cairo PDFs (329 + 0 and 333 characters).

### Real-app check for r5 (private headless sway, real hover, click and typing)

Run on `/tmp/grove-s1208-sp-vault`, with a snapshot taken first:
- **Setup.** A scratch note `r5 scratch` holding `body one`.
- **Refused Create.** The vault name, then Manage vaults…, then Create new vault…, then the vault's own path and Enter. The prompt came back with the path and "Could not create vault: already exists: /tmp/grove-s1208-sp-vault.", and no notice.
- **Escape returns to the note.** Escape, then ` two`: the file read `body one two`.
- **Not reproducible by hand.** The deferred-notice paths need the refusal to arrive late, and the real backend answers within milliseconds. They are covered by the held-request browser cases.
- **Cleanup.** The scratch note was deleted through the app and is in `.trash`. A diff against the snapshot shows nothing else changed. Session stopped.

### Net change for r5

- **Source:**
  - `src/shell/vaultSwitcher.ts`: `watchWriting`, `retarget`, and the sticky retry notice
  - `src/shell/notice.ts`: sticky notices with a close button, `onClick` that can keep the notice, and focus kept on click
  - `src/styles/base.css`: `.notice-dismiss`
- **Scripts:**
  - `scripts/browser.mjs`: exit promises recorded at spawn
  - `scripts/pdf-text.mjs`: text, graphics-state and operator subset narrowed, and glyph widths
  - `scripts/test-s1208-sp.mjs`: the r5 focus, composition and notice cases, the new reader cases, and the first-use wording

## Review r6 fixes

Codex review r6 of a8fdbd98 gave FAIL with three should-fix items and three nits. All six are addressed, and all the changes are small.

### Should-fix 1: a menu still open when the refusal comes keeps Escape, and the retry waits

- **Deferred like a modal.** In `src/shell/vaultSwitcher.ts` the refusal now also defers to the retry notice while a menu is open (`isMenuOpen()` from `menu.ts`), as it already did for a modal. The prompt therefore never mounts under a menu whose window capture listener would take the first Escape.
  - The notice is clicked or activated later, after the menu is gone. A pointer press on the notice closes the menu first through its outside-press handler, which runs on pointerdown.
- **Test (real clicks and keys):**
  - Create from B is held, then a click on the vault name opens its menu, and the request is released.
  - The menu stays up, no prompt opens, and one retry notice appears.
  - Escape closes the menu. Then the notice's button and Enter: the prompt asks again with the path.
  - Escape, then `v`: B gets it and A is unchanged.

### Should-fix 2: writing is tracked per note, not per pane

- **Keyed by note.** `watchWriting(noteOf)` keys its timestamps and open compositions by the note an editor shows: `EditorView.findFromDOM` on the event's `.cm-editor`, then `ws.editors.pathOf(view)`. Before, it keyed by the `.cm-editor` element. A pane has one editor that swaps notes when its tab changes, so typing in A followed by a switch to B's tab in the same pane counted as writing in B.
- **Test (real clicks and keys), next to the split-pane case:**
  - A's pane also has B as a tab. Create from A (held), type `xy` in A.
  - Click B's tab header in the same pane, then click into B, all within the typing window.
  - Release: the prompt asks again at once. Escape, then `u`: B gets it and A is unchanged.

### Should-fix 3: an ExtGState is read whole, so signed or nested values cannot slip through

- **`extGStateAlpha(dict, where)`.** In `scripts/pdf-text.mjs`, this replaces the key scan. It consumes the whole dictionary, entry by entry, against one scalar grammar: a name, a number with optional sign, or true/false.
- **Each key has one allowed kind of value:**
  - `/Type /ExtGState`
  - the numbers `/ca`, `/CA`, `/LC`, `/LJ`, `/LW`, `/ML`
  - `/BM /Normal`
  - `/SA` as a boolean

  Any other key, any other value, or anything left over (a nested dictionary, array, string or reference) fails. `/ca +0` is read as 0, so text under it fails as transparent.
- **New self-checks:**
  - `/ca +0` is refused: "text painted with fill alpha 0"
  - `/SMask << /S /Luminosity >>` is refused: "entry not supported"
- **Same text as before** on all four real PDFs: Chromium's note (503 characters) and blank control, and the app's two Cairo PDFs. Cairo's own state `<</CA 1 /ca 1 /LC 1 /LJ 1 /LW 2 /ML 4 /SA true /BM /Normal>>` reads.

### Nits

- **One pending retry, reachable from the keyboard:**
  - `notice()` takes an action label, which becomes a real button (`.notice-action`, "Fix the path"), so Tab and Enter or Space reach the retry.
  - `closeNotice(el)` is exported. The switcher keeps the one pending retry notice and closes it when a newer refusal is deferred.
  - Choosing the retry from the notice's own button does not make that button the return target: `retarget` ignores focus inside a notice, so the target stays the note.
  - The tests count `.notice-action` buttons and check that there is exactly one after a second deferred refusal. They activate the button with Enter.
- **The reader's limits** are stated in its header. It follows drawing commands and positions, not final pixels: a glyph outside a /CropBox but inside the MediaBox counts, and a later opaque fill over counted text does not uncount it. The interpreter is not extended. The file grew by 21 lines: the full ExtGState check replacing the key scan, and the stated limits.
- **Hover wording.** I checked it: only the private-sway real-app sections claim hover, and there the pointer was moved onto the vault name and menu items before each click. The browser test claims real clicks and keys, which is what it asserts. It sends pointer moves before clicks but asserts no hover-only state. No wording changed.

### Results for r6 (every run through gheavy, one at a time)

- **First gated run:**
  - tsc passed. SI passed.
  - The full suite ran 136 commands and 130 passed. The four known failures (test-r27a, test-r27g, test-canvas-notes, test-math) failed as usual, and two more failed:
    - **vitest.** One timing check, `unlinked.test.ts` "is quick on a long note", took 306 ms against its 300 ms limit. Rerun alone in the gate, vitest passed all 148 files (2253 tests).
    - **test-s1208-sp.** The new keyboard step failed: Enter on the focused "Fix the path" button did not open the prompt. The test sent Enter as a bare key-down with no character, which a browser does not treat as activating a focused button; a real keyboard sends the character. The test now sends Enter with its character, as a keyboard does, and first checks that the button has focus. The app code did not change.
- **Rerun after that fix:**
  - tsc passed. SP 85/85, including the r6 menu, stacking, keyboard and same-pane tab cases and the `/ca +0` and nested-dictionary reader negatives.
- **On the 3f02350f sources of the seven swapped files:** 28 of 85 checks fail, including every r6 case. The fixed sources were restored afterwards.
- **Not rerun for r6:** the three broken export copies (stall, nopdf, dies). r6 did not touch the export path they exercise; the r5 results stand.
- **Reader on this run's PDFs:** Chromium's note (503 characters) and blank control read the same text as the r3 reader. So do the app's two Cairo PDFs (329+0 and 333).
- **Afterwards:** the tracked screenshots were unchanged and the working tree held only the r6 edits.

### Real-app check for r6

None this round. The r6 changes are covered by real clicks and keys in the headless browser test. The r5 private-sway check of the refused Create, Escape and typing still applies, because the direct ask path is unchanged when no menu is open.

### Net change for r6

- `src/shell/vaultSwitcher.ts` (+46/−27):
  - defers the retry while a menu is open
  - tracks writing per note
  - keeps one pending retry
- `src/shell/notice.ts` (+11/−1): the action button and `closeNotice`
- `src/styles/base.css` (+2): button styles
- `scripts/pdf-text.mjs` (+30/−9): the whole-dictionary ExtGState check and the stated limits
- `scripts/test-s1208-sp.mjs` (+85/−2): the menu, stacking and keyboard case, the same-pane tab case, and two reader negatives
