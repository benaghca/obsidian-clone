# S1208 SA: caret markers beside embeds only in focused Live Preview

Branch `rebuild/s1208-sa` from local main 79c09a1. This covers review RU r1's two should-fixes on `caretEmbeds` (`src/editor/livePreview.ts`).

## How it was checked

- **Headless Chromium:** `scripts/test-s1208-sa.mjs`, with native CDP pointer, wheel and key input against the mock vault.
- **Real Tauri app (WebKitGTK):** run only inside a private headless sway (`WLR_BACKENDS=headless`, its own socket under `/tmp/grove-s1208-sa-run.*`, `WAYLAND_DISPLAY` set to it, `DISPLAY` unset). Input came from the virtual pointer and keyboard on that socket, and screenshots from `grim` on it.
  - RY's vite held port 1420, which the prebuilt debug Grove loads. So `/mnt/build/cargo/grove-s1208-rd` was reflink-copied (btrfs, no data copied) to `/mnt/build/cargo/grove-s1208-sa`, and this worktree's Grove was built there with `cargo build --offline` and `TAURI_CONFIG={"build":{"devUrl":"http://localhost:1421"}}`. Only the `grove` crate rebuilt (9 s).
  - This worktree's vite ran on 1421.
  - Vault: `/tmp/grove-s1208-sa-vault`.
  - "Before" served 79c09a1's `livePreview.ts` from the same tree. Everything was stopped afterwards.
- **Measure:** the PDF viewer's top edge, from the screenshot (column x=700, first row unlike the page background).

## 1. The marker followed the raw selection

On 79c09a1 `caretEmbeds` looked at `view.state.selection`. The old line decorations (before RU) looked at the selection only in focused Live Preview. So a caret left beside an embed kept the embed's widget buffer showing, an empty line beside it, where no caret is drawn:
- after the focus moved out of the editor (a click in the file tree);
- in Reading view, switched to with Ctrl+E while the caret was there;
- in Reading view opened on a note that starts with an embed: the selection is at 0, the embed's start, so an empty line showed above the PDF.

**Change:** the marker follows `revealAround(view)`, the same gate Live Preview uses to reveal markup: the selection in the focused editor, nothing in Reading view or when unfocused. A focus change or a mode switch is an update, so the classes come off at once.

**Before / after (PDF top edge, px):**

| Case | Chromium before | Chromium after | Real app before | Real app after |
|---|---|---|---|---|
| Caret on another line | 32 | 32 | 186 | 186 |
| Caret before the PDF, focused Live Preview | 56 | 56 | 210 | 210 |
| Then a click in the file tree | 56 | **32** | 210 | **186** |
| Caret there, Ctrl+E to Reading view | 56 | **32** | 210 | **186** |
| Note starting with a PDF, opened in Reading view | 32 (8 + one line) | **8** | 186 | **162** |

- In the last row the PDF is the note's first line. Before, it sat one line (24 px) below the title, and now it sits right under it.
- **Focused Live Preview is unchanged:** one line of room beside the caret, no jump. Typing `K` there after Ctrl+E back to Live Preview landed before the PDF in both browsers (`intro\nK![[Doc.pdf…`).

## 2. A redraw found by measuring

CodeMirror's measure loop (`EditorView.measure`, CodeMirror view 6.43) calls `updateAttrs()` before `docView.update()`. When a viewport change drew the caret's embed again, the content-attributes step marked the old element or found no line, and the class could be missing when `updateSelection(true)` put the caret in.

**Change:** the same marking (`markCaretEmbeds`) also runs from a view plugin's `docViewUpdate`. CodeMirror calls that after every redraw: in `update()`, and in `measure()` before the caret is put in. The content-attributes call stays, since a caret move draws nothing and only that call sees it. Running the marking twice is harmless: it clears and sets the same classes.

**Could it be shown failing on 79c09a1? No.**
- Wheeling a 400-line note far from the caret and back drew the PDF again (a new element).
- So did six single jumps of `scrollTop` (as a scrollbar drag moves).
- In every case the new element had its class at each DOM change a `MutationObserver` saw, on the old code too. A later pass of the same measure loop (heights checked again) reads the attributes once more, after the redraw.

So the failure needs a redraw in the measure loop's last pass, which I could not produce without a timing hack. The test keeps the scroll-away-and-back case as a guard:
- the embed is drawn again;
- at no DOM change on the way does it lack its class;
- it ends with its room, and a typed key lands beside it.

In the real app the same scroll (wheel to the end of the note and back) kept the room (210 px) and `Q` landed before the PDF.

## Tests

`scripts/test-s1208-sa.mjs`, added to the end of `npm test`:
- the caret before a PDF in focused Live Preview gets one line of room;
- a file-tree click: no room, no marked embed, the selection kept;
- a click back: room again;
- Ctrl+E to Reading view: no room;
- Ctrl+E back: room, and `K` typed lands there, then Ctrl+Z;
- a note starting with a PDF, opened in Reading view: no room above it;
- the long-note scroll-away-and-back guard described above.

**New code:** all 22 checks pass.

**On 79c09a1** (`CHECK_SOFT=1`, only `livePreview.ts` swapped back), 3 checks fail: the unfocused case, Reading view switched to, and Reading view opened on a leading PDF.

**Also run on the new code, all exit 0:** `tsc --noEmit`, `test-s1208-ru`, `test-embed-typing`, `test-web-embeds`, `test-reading-blocks`, `test-pdf`, `test-reading`, `test-editing-feel`.

**Full `npm test` list,** run command by command (the chain stops at the first failure), with vitest via `npx vitest run`: 117 of 123 exit 0 on the first pass. Vitest: 2192 tests passed. The six that didn't:
- **`test-ribbon`** (exit 13, an unsettled top-level await): passed when run again alone.
- **`test-math-typing`** "Tab accepts the picked command while the list is open": `$\fr` then Tab picked `\forall`, the list still filtered on `f`.
  - It failed again in a rerun of the four failures together.
  - It passed on 79c09a1's `livePreview.ts`, and then twice more on the new code at load 2.4.
  - So it is a timing check that flakes under load. SA adds no work while math is typed: the marking returns at once with no caret beside an embed.
- **`test-canvas-notes`** ("Failed to resolve module specifier \"@codemirror/state\"") and **`test-math`** ("KaTeX fonts are loaded from the app itself"): both fail the same way on 79c09a1's `livePreview.ts`. This worktree's `node_modules` is a symlink into the OB worktree. Both passed in RU's worktree, which has its own `node_modules`, so this setup is the likely cause. SA does not touch canvas or math.
- **`test-r27a`** "status bar is a right-hand cluster" and **`test-r27g`** "pills are 13px normal text…": the known Chromium 158 failures (RD finding 9b, and RD's baseline log). They fail the same way on main.

## Net line change

Against 79c09a1: +161 / −9 (net +152).
- `livePreview.ts` +14 / −8: the gate, the `docViewUpdate` plugin, and the comment.
- `test-s1208-sa.mjs` +146 (new).
- `package.json` (test list): 1 / 1.

## Known gaps

- Issue 2 has no test that fails on 79c09a1 (see above). The guard would catch a regression of the observable result.
- `view.hasFocus` is false while the window itself is in the background. A caret beside an embed then loses its room until the window is back. That is one line, the same moment Live Preview hides revealed markup, so it was left to match it.
- Out of scope, as the brief says: a saved layout of only blank tabs, and the image and audio/video pending-load race.
