# S1208 SJ: Export to PDF offers "<note name>.pdf"

RW finding 8 (third real-app day): Export to PDF opened WebKitGTK's print dialog on "Print to LPR". Choosing "Print to File" offered `output.pdf`, in the process's current folder.

## What changed

- **Linux app: the print dialog is opened by Grove, already set up.**
  - New command `print_pdf` (`src-tauri/src/pdf_export.rs`, registered in `lib.rs`, `build.rs` and the default capability).
  - It runs a `webkit2gtk::PrintOperation` on the calling window's webview. Its `gtk::PrintSettings` set:
    - the printer: GTK's file printer, looked up by GTK's own translation of "Print to File" (`dgettext("gtk30", …)`), so it also works in other locales;
    - `output-file-format`: `pdf`;
    - `output-uri`: `<folder>/<note name>.pdf`, percent-encoded with `glib::filename_to_uri`.
  - The folder is the last one the user printed to in this run of the app, which is read back from the dialog's settings on `finished`. Before any export it is the XDG Documents folder, or the home folder if there is none. It is never the process's working folder.
  - The command resolves on Cancel at once, or on WebKit's `finished` after Print. WebKit renders the pages after the dialog closes, so the page is put back only once the PDF is written. An error from `failed` is returned to the page.
  - The file name is the note name with `/` and NUL turned into `-`. An empty name becomes `Untitled.pdf`.
  - Only crates already linked are used (`webkit2gtk` and `gtk`, both already direct Linux dependencies). No new crates or packages.
- **Other platforms and the browser preview:** `print_pdf` returns false off Linux, and the page then calls `window.print()` as before. While that runs, the page title is set to the note's name, because Chromium and WebView2 offer the title as the "Save as PDF" file name. It was "<note> - <vault> - Grove". The title is put back afterwards.
- **`appCommands.ts` `exportPdf`:**
  - It awaits `api.printPdf(noteName)` in place of the blocking `window.print()`.
  - RW's put-back (theme, view, print classes, one export at a time) is unchanged and now runs when the promise settles.
  - A failed print puts the page back and shows "Couldn't export this note to PDF.", using the existing small notice.

## Before / after (real app, private headless sway, real clicks and typing)

How the real app was run:
- **Binaries:** both were built from this worktree. 4c39488's Rust and the two front-end files were checked out for "before", then restored.
- **Isolation:** `HOME=/tmp/grove-s1208-sj-home`, its own `XDG_CONFIG_HOME`, and the working folder `/tmp/grove-s1208-sj-cwd`.
- **Note:** `SJ/Q4 plan – café (draft).md`.
- **Input:** opened by clicking in the file tree, then Ctrl+P, typing "export to pdf" and pressing Enter.

| | 4c39488 | SJ |
|---|---|---|
| Printer selected when the dialog opens | Print to LPR | **Print to File** |
| File offered, HOME with an XDG Documents dir | `~/Documents/output.pdf` | **`~/Documents/Q4 plan – café (draft).pdf`** |
| File offered, no XDG user dirs (RW's case) | `/tmp/grove-s1208-sj-cwd/output.pdf` (the working folder) | **`~/Q4 plan – café (draft).pdf`** (home) |
| Where Print wrote it | `Documents/output.pdf` / `grove-s1208-sj-cwd/output.pdf` | `Documents/Q4 plan – café (draft).pdf` / `~/Q4 plan – café (draft).pdf`; working folder empty |
| Next export after saving as `../Exports/Renamed.pdf` from the file button | — | chooser opens in `Exports`, offering `Q4 plan – café (draft).pdf` again |
| Cancel | page put back | page put back, no file written |
| Print when the file exists | — | GTK asks to replace it; Cancel keeps the file |
| Page after Print | Source/Live and dark scheme back | same (RW's fix kept) |
| PDF content | light scheme, note pane only | same: 1 page, `pdftotext` gives "Q4 plan – café (draft) / Q4 plan / Ship the export." |

- The page behind the dialog is in Reading view in the light scheme, as before.
- Screenshots are in `/tmp/grove-s1208-sj-shots`:
  - before: `before1`–`before4`;
  - SJ: `a4`, `a5`, `b1`, `d1`, `d2`, `e1` and `n2-*`;
  - the rendered PDF: `pdf1-1.png`.
- Typing a new name: on opening, GTK's save chooser selects only the name stem. Typing a relative path over it (`../Exports/Renamed`) worked. Clearing the whole field with Ctrl+A and Backspace through `wtype` did not, so I cancelled that attempt. That was a test-input problem, not an app one.
- Everything I started (sway, pointer, vite on 1427, the app) was stopped afterwards. The scratch dirs are `/tmp/grove-s1208-sj-*` only.

## Tests

- **`src/printPdf.test.ts` (vitest, the Tauri path with a mocked `invoke`), 3 tests:**
  - `print_pdf` is called with the note name and `window.print()` is not;
  - when it returns false, `window.print()` runs with the note name as the title, and the title is put back;
  - an error rejects without a second print.
  - On 4c39488's `api.ts` and `appCommands.ts`: **3/3 fail**.
- **`scripts/test-s1208-sj.mjs` (headless Chromium, mock vault, real keys through the palette), 7 checks, in `npm test`:**
  - the title during the print is "Q4 plan – café (draft)";
  - the note is printed in Reading view, light scheme, one pane;
  - afterwards the title, view (Source) and dark scheme are as before;
  - a throwing print puts the page back and shows the notice.
  - On 4c39488: **2 fail** (the title; the notice). The rest pass, as RW's put-back already did.
- **`pdf_export.rs` unit tests (3):** the file name; Documents if it exists, else home; the `output-uri` percent-encoding (`My%20note%20%231%20%C3%BC.pdf`) and the round trip back to its folder.
- **`lib.rs` manifest tests:** `print_pdf` is in `build.rs` and the default capability.
- **Windows:** `cargo check --target x86_64-pc-windows-msvc --offline` gives **the same 24 errors and 2 warnings on 4c39488 and on SJ**.
  - The errors are existing Unix-only code in `history.rs`, `vault.rs`, `fsutil.rs` and `config_io.rs` (SF's open round).
  - The warnings are in `clipboard.rs`.
  - SJ's first version added an unused `Path` import warning off Linux; that is fixed (7e12c42).
  - Off Linux `print_pdf` returns `Ok(false)` without touching GTK, so Windows keeps `window.print()`, now with the note name as the title.

## Full run (on 7e12c42)

Every `test` and `posttest` command, run one at a time through the gate, each continuing past failures: **129/133 exit 0**.
- tsc: 0.
- vitest: 143 files / 2223 tests passed.
- test-s1208-sj: 0.
- test-rw-day (RW's Export to PDF put-back checks): 0.
- Rust: `cargo test --lib`: 344 passed, 0 failed (7 ignored).
- Failures: test-r27a, test-r27g, test-canvas-notes and test-math, the four already known on main (4c39488's merge note lists the same four).
- Tracked screenshots the run rewrote were restored.

## Net line change

+280/−9 in `rebuild/app` (10 files):
- **Code +128/−8:**
  - `pdf_export.rs` +89;
  - `lib.rs` +10/−1;
  - `api.ts` +16;
  - `appCommands.ts` +10/−6;
  - `build.rs` +1;
  - capability +2/−1.
- **Tests +139:**
  - `test-s1208-sj.mjs` +66;
  - `printPdf.test.ts` +42;
  - `pdf_export.rs` tests +31.
- **Other:** `package.json` ±1; the generated `permissions/autogenerated/print_pdf.toml` +11.

## Known gaps

- **The dialog in a test:** the native GTK dialog can only be driven in the real app. It was driven in the headless sway above, but no automated test opens it. The automated tests cover the call (`print_pdf` with the note name), the settings it builds (`output_uri`, the folder rule), and the page side.
- **Existing file:** if `<note name>.pdf` already exists in the folder, the dialog offers it again. On Print, GTK asks before replacing it: "A file named “Q4 plan – café (draft).pdf” already exists. Do you want to replace it?" (`ow1.png`). Cancel there left the file untouched, and cancelling the print then put the page back (`ow2.png`). Grove adds no prompt of its own.
- **A note window:** "Open in new window" windows call the same command on their own webview. This was not tried in the real app this round.
- **Linux printer name:** if a system had no GTK file printer backend, the preset printer would not be found. The dialog would then fall back to its default printer, with the file settings unused. Normal GTK installs ship the file backend.
- **The remembered folder** lasts for the run of the app only. It is not saved across restarts.
- **Not built:** S2 waits on the owner. I did not touch SH, SI, RY, SF or RZ files.
