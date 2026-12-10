# S1208 RP: link menu folder line, "Note > Heading" links

Branch `rebuild/s1208-rp` from local main 8038b29. This round covers the polish findings 9 and 11 from RA (`S1208_RA_FINDINGS.md`).

Commits:
- `13d1e30`: the link menu puts a note's folder on its own line;
- `4314547`: links to a heading or block read "Note > Heading" in Live Preview and Reading view;
- `2e96dff`: tests (`test-link-display.mjs`, `real-app-links.sh`, and the test added to `npm test`);
- then this notes commit.

## Both findings confirmed in the real app first

I ran the release app (built from this tree, loading the page from Vite) in a private headless sway, using `WLR_BACKENDS=headless`, its own `XDG_RUNTIME_DIR` and socket, and `DISPLAY` unset. Keys came from wtype and screenshots from grim. The script is `scripts/real-app-links.sh`. I ran it against the old frontend (8038b29's three files checked out) and then the new one:

| | 8038b29 | this round |
|---|---|---|
| `[[Ada` menu, note in `People/` | `Ada ParkPeople/` on one line | `Ada Park`, with `People/` on a smaller line under it |
| `[[Tax prep#Plan]]`, Live Preview | `Tax prep#Plan` | `Tax prep > Plan` |
| `[[Tax prep#^abc]]` | `Tax prep#^abc` | `Tax prep > ^abc` |
| `[[#Local]]` (this note's heading) | `#Local` | `Local` |
| `[[Tax prep#Plan\|the plan]]` | `the plan` | `the plan` (unchanged) |
| Reading view (Ctrl+E) | as Live Preview | `Tax prep > Plan` etc. |
| `Links.md` on disk after viewing both modes | unchanged | unchanged |

Two script problems came up while setting this up:
- A Ctrl+End typed as text sent Ctrl+E, Ctrl+N and Ctrl+D. The script now sends the End key itself.
- When a wtype call exits, its virtual keyboard goes away and the window loses focus, which closes the menu. The typing now ends with a pause that keeps it connected while the screenshot is taken.

## 9: the folder on its own line

`wikilinkComplete.ts` gives a note option that has a folder an extra class, `mod-in-folder`, through the `optionClass` that CodeMirror already calls when it builds a row. In CSS, that row stacks the name and the folder: the folder is in the smaller muted text, cut off with an ellipsis when too long, and the row is 47px tall like the alias rows. A note at the root stays one line (31.5px).

There are no new elements, no measuring and no extra work while the menu opens or filters. Timing from each real key to the first frame whose menu shows that key's query, for `[[`, `A`, `d`, `a`:
- before: 33, 9, 11, 11 ms;
- after: 18, 10, 11, 12 ms.

Both are within a frame or two (the test's limit is 50ms).

## 11: "Note > Heading"

In `decorateWikiLink` (`livePreview.ts`), a link with no alias draws each `#` and the spaces around it as " > ":
- The " > " is a small replace widget inside the link's own mark span. That span carries `data-href`, so a click on the " > " follows the link and a Ctrl+hover on it previews the note. The widget passes events on to the editor.
- A link to a heading in the same note (`[[#Local]]`) has nothing before its `#`, so the `#` is hidden and the link reads "Local". This matches how the Properties block already labels such links.
- Other cases:
  - `[[Note#A#B]]` reads "Note > A > B";
  - `[[Note # Plan]]` reads "Note > Plan";
  - a trailing `#` is hidden.
- An alias shows only the alias, as before.

Only the drawing changes:
- The document and the file keep `[[Tax prep#Plan]]`, and the link target (`data-href`) is unchanged.
- With the caret in the link, the source shows as before.
- Reading view, table cells and embedded notes draw through the same function, so they match.
- Note embeds (`![[Tax prep#Plan]]`) still show the section.

## Tests

`scripts/test-link-display.mjs` runs in headless Chromium with real key events, mouse clicks and Ctrl+hover. It has 26 checks, and 14 of them fail on 8038b29:
- the folder line's position;
- five link texts (all but the alias), in Live Preview and in Reading view;
- the table cell, in both modes;
- the " > " being inside the link.

The checks that also pass on 8038b29 are:
- a root note stays one line;
- menu timing;
- a click on the folder line inserts `[[Ada Park]]` and leaves that note unchanged;
- the alias;
- the embed still shows the section.

On the new code only (they need the " > "), these pass:
- the caret in the link shows its source;
- Ctrl+hover on the " > " previews "Plan body text";
- a click on the " > " opens `Tax prep.md` at `## Plan`;
- the note on disk and in the editor stays `[[Tax prep#Plan]]`.

`scripts/real-app-links.sh` is the real-app check above.

### Whole suite (gated, one command at a time)

At `2e96dff`:
- `tsc --noEmit` is clean.
- Every command of `npm test` and `posttest` runs one by one, vitest included: 110 of 112 pass.
- The two failures are `test-r27a` ("status bar is a right-hand cluster") and `test-r27g` ("pills are 13px…"). They also failed on main in round RV and don't touch links or the editor.
- Tracked screenshots were restored after the run.

## Net line change against 8038b29

- App code and CSS: 3 files, +42 −1.
- Tests and scripts: `test-link-display.mjs` (176 lines), `real-app-links.sh` (80), and one entry in `package.json`'s test script.

## Known gaps

- Obsidian isn't on this machine, so its exact text for `[[#Heading]]` and `[[Note#^id]]` isn't checked against Obsidian. They follow the "Note > Heading" form in the brief and what the Properties block already shows.
- The sway session has no pointer, so hover and click on links are tested in headless Chromium; the real app was keyboard only.
- Seen and not changed (out of scope): the embedded section shows its block ID (`Plan body text. ^abc`). Obsidian hides block IDs in rendered text.
- The missing-note embed box and the canvas card title keep their own wording. Canvas already uses "›" for a file card's subpath.
