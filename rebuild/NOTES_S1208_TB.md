# S1208 TB notes: fourteenth real-app day

Branch `rebuild/s1208-tb`, from main a9703856 (TA merged). The findings, ranked and compared with Obsidian, are in
`S1208_TB_FINDINGS.md`.

## How the day was run

- The debug binary `/mnt/build/cargo/grove-s1208-sv/debug/grove` (no Rust change since its build), its frontend served
  by Vite from this worktree on port 1490, so the app ran a9703856's code and then the fixes as they were made.
- A private headless sway (`ROUND=tb`, socket under `/tmp/grove-s1208-tb-run`). The app, the input driver, `grim`,
  `wl-copy`/`wl-paste` and Obsidian used only that socket. Screenshots: `/tmp/grove-s1208-tb-shots`.
- From the middle of the day Vite ran with SH's read-only page probe (`scripts/sh-real/probe.mjs`), from a config in
  `/tmp/grove-s1208-tb-tools`, for positions, focus and page errors.
- Vault `/tmp/grove-s1208-tb-vault`, its pristine copy beside it. Obsidian on `/tmp/grove-s1208-tb-obsvault`, profile
  `/tmp/grove-s1208-tb-obs`, with no network.

**A slip of mine:** at 08:16 (Dec 22) my first try at that probe config used Vite's default cache folder, which is in the
shared `node_modules`, and cleared its `deps`. RY's full run was going then; Vite builds the folder again by itself, but
if one of RY's scripts failed around that minute with a module that would not load, that is why, and a rerun settles it.
The config has had its own cache folder since.

## Changes

| Finding | Files | What |
|---|---|---|
| 1 crash | `media.ts`, `editor/embeds.ts`, `shell/pane.ts` | `canPlayMedia()`: no player is given a file where the page says it can't play WAV |
| 2 switcher | `shell/switcherItems.ts`, `quickSwitcher.ts`, `prompt.ts`, `propertyIndex.ts`, `editorHost.ts` | Aliases and folder-and-name matches. The prompt opens at once with the aliases it knew and is made again when the current ones arrive. The alias reader moved from `editorHost.ts` to the properties index, so the `[[` menu and the switcher share it |
| 3 Canvas clipboard | `canvas/clip.ts` (new), `cards.ts`, `editing.ts`, `view.ts`, `controls.ts` | Ctrl+C, X, V. The clipboard holds the cards' text; the cards themselves stay in the page and are pasted while the clipboard still holds that text |
| 4, 16 drawing | `drawing/clip.ts` (new), `drawing/editor.ts`, `drawing/view.ts` | Copy, cut, paste, duplicate, a right-click menu, pasted text and pictures, Excalidraw's O and number keys |
| 3, 4 | `editor/clipboard.ts` | `readKeyPaste`: Ctrl+V outside a text field is caught in a hidden one, the only way WebKitGTK gives a page another app's text |
| 5 PDF cards | `canvas/mediaCard.ts` (new), `view.ts`, `cards.ts`, `canvas.css` | PDF viewer or player in the card, through the board's six frame slots |
| 6, 7, 11, 12 | `canvas/presentSession.ts`, `bodies.ts`, `view.ts`, `canvas.css` | The pane covers the window; a redraw resumes the show; the wheel scrolls a slide's note; no header, no selection ring |
| 10 | `drawing/view.ts`, `drawing.css` | `will-change` only while the drawing moves, as the Canvas does |
| 13 | `canvas/spacing.ts`, `editing.ts`, `canvas.css` | A small card gives up padding for its text; a double-click on its top or bottom edge fits it |
| 14 | `canvas/controls.ts` | The toolbar of one edge goes beside it when above would cover a card |
| 15 | `graph/source.ts` | A group with a blank query is left out |

App code without tests: about +770 −70. No new packages or crates, no Rust change.

- Files stay in Obsidian's formats: JSON Canvas as before; pasted drawing elements are ordinary Excalidraw records.
- Stayed out of SZ (`sidebar.ts`, `dom.ts`, `keys.ts`, `hoverPreview.ts`), SY (`tables.ts`, `vault.ts`), SX (`format.ts`,
  `blocks.ts`, `fileOps.ts`, `menus.ts`), RY (`main.ts`, `vaultWrite.ts`, `bases/cells.ts`) and SF (`src-tauri`).

## Regression tests

`scripts/test-s1208-tb.mjs` (real CDP keys, clicks, double-clicks, drags and wheel on the mock vault; every check is
reported): 36 of 36 pass on the fix, 23 fail on a9703856's app code (a separate copy of that tree). What that old run
does **not** show: the drawing part stopped at its first paste, so the later drawing checks, the layer check (finding
10) among them, never ran on the old code; and the wheel-scroll check (11) passes there, because its card was selected
and so already scrolled. Those two were seen before and after in the real app only. The removed header (12) and the
selection look on a slide have no check of their own.

Unit tests: `switcherItems.test.ts`, `canvas/clip.test.ts`, `drawing/clip.test.ts`, `media.test.ts`.
`readOrdering.test.ts` had an empty graph group matching every note; it now expects that group to be left out.

## Full suite

Every command of `npm test` and `posttest` (148), each on its own through `gheavy`: 143 passed. `test-r27a`,
`test-r27g`, `test-canvas-notes` and `test-math` failed, as on main (known). `test-table-links` failed because it
stands in for the properties index's `notes`, which the moved alias reader no longer went through; the reader goes
through it again. **Not rerun after that last edit** (the gate stayed busy): run `bash /tmp/grove-s1208-tb-tools/last.sh` through `gheavy` (tsc, `test-table-links`, `test-s1208-tb`). Before it, `tsc --noEmit` had no errors. Rewritten screenshots restored.

## Left for later

Findings 8 (menu Paste with another app's text; needs a Rust command) and 9 (SY's fix, check after its merge), the "Left as
they are" list, and `gst-plugins-good` for this machine and the package.
