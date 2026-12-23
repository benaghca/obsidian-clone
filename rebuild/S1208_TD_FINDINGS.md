# S1208 TD findings: a real-app day on merged main 67f3a800

- **App:** the real Tauri debug build of 67f3a800 (`CARGO_TARGET_DIR=/mnt/build/cargo/grove-s1208-td`, `cargo build --offline`, `devUrl` set to `http://localhost:1494` with `TAURI_CONFIG`). Its page came from this worktree's Vite on :1494, so every fix was checked in that same app.
- **Where it ran:** a private headless sway with its own socket in `/tmp/grove-s1208-td-run`, `DISPLAY` unset. Real input through `scripts/ra-day/vinput.py`; screenshots with grim on the same socket. Nothing opened on the user's screen.
- **Vaults:** `/tmp/grove-s1208-td-vault` (the day), `-pristine` (its copy, for the diff at the end), `-obsvault` (Obsidian's copy). Obsidian ran offline with a scratch home, in the same private sway.

Most serious first. Nothing crashed and no note lost text.

**One slip of mine:** the scratch app kept the real `HOME`, so the first PDF export wrote `Rich day.pdf` into `/home/chris`. No file of that name was there before (the print dialog asks before replacing, and did not ask). I moved it to scratch, gave the app a scratch `HOME`, and later exports went there.

## Fixed: broken daily flows

### 1. A wheel through a long note was cut short or thrown back
Steps: open a long note, turn the wheel three notches at a time (446 px a step).

| | Each step of 446 px |
|---|---|
| 67f3a800 | often less, or backwards: 962 → 920, 892 → 909; the long note 287 or 201 |
| Fixed | 446 every step until the note's end, first and second time through, both views |

WebKit lays newly drawn lines out through a page that is briefly shorter, and clamps the scroll to it. Also, a caret's `# Heading` lost its look when scrolled away, shrank, and moved the page.

### 2. Back, Forward and a tab switch lost the place in a note
Steps: scroll to 1110, open another note, press Back. On 67f3a800 it came back at 328 every time, in both views. Now it returns to the same pixel.

### 3. Some of Obsidian's own `.base` files did not open, or showed errors
- A formula of several lines (`|-`, which Obsidian writes) gave "Unsupported YAML"; so did lists at their key's own indentation, and a name with an unpaired quote (`The '90s`). All open now, and an edit (a sort, a group, a new view) keeps the rest of the file, comments included.
- Formulas: `if` with two arguments, `title`, `replace`, `slice`, `split`, `repeat`, `reverse`, `containsAll`, `containsAny`, `abs`, `ceil`, `floor`, `sort`, `unique`, `flat`, `filter`, `map`, `reduce`, `isTruthy`, `toString`, `date()`, `time()`, `.hour`, `.minute`, `.second`, and `file.hasTag` with several tags.

### 4. An aliased link in a table did nothing
`[[Sourdough\|bread]]` in a table was drawn faded, as missing, and a click did nothing. Now it is drawn as a link and opens the note.

### 5. An exported PDF left out folded sections
Steps: fold a heading, Export to PDF. The section's text was not in the PDF, with no warning. Now the PDF of the folded note has the same text as that of the open one, and the fold comes back after. (A callout folded with `-` stays folded.)

### 6. Copying code from a list copied only its first line
The copy button now copies every line, without the list's indent. It also said nothing: it now shows "Copied" (or a tick) for a second, and in Reading view shows while the pointer is anywhere over the block. A right click no longer copies.

### 7. Outgoing links and unlinked mentions missed links and names
- Outgoing links left out `[Markdown](links.md)`. Two missing notes of one name in different folders were one row, and a click made the note in the wrong folder.
- Unlinked mentions (both panes) did not know a note's aliases.
- Backlinks offered to link a mention inside a note's properties, which can break their YAML. Those are no longer listed.

## Fixed: rough spots

8. **Tasks:** `- [-]` and `- [/]` were not tasks. They are now ticked boxes, not struck through, as in Obsidian. A tick made while the keyboard was in a sidebar could not be undone with Ctrl+Z; now it can.
9. **Reading view:** Ctrl+Home stopped below the title and Ctrl+End above the footnotes; both now reach the end. A footnote's ↩ stood on a line of its own; it is now after the text.
10. **Folded heading:** its "…" was a white box on the dark theme.
11. **PDF:** a heading could be the last line of a page, away from its text, and a fold arrow under the pointer was printed. Neither happens now. (The first fix for the heading cut the end off a PDF with many headings; found and fixed in review r1, see the notes.)
12. **Settings:** after a search, a click on the section that was already selected left the search results up.
13. **Search:** `tag:#lab` counted 0 for a note with the tag in its properties. It counts 1.
14. **Bases:** the text in Configure view's lists was cut in half; Row height was offered for views that have none.

## Used all day, nothing to fix
Outline jump and highlight, the Tags pane, the command palette, footnote hover, jump and back, inline and block math while typing and drawn, heading and nested callout folds, Settings applied at once and kept over a restart, Bases sort, group, summary, filter menu, renamed column (notes unchanged), Cards, and New in the filtered folder, a 56-page PDF whole to its last line.

## Logged, not fixed
- **Quick switcher (TB):** `Lab/Books` does not find `Lab/Books.base` and offers to make a note. Obsidian opens the base.
- **Search:** a tag found in properties shows no line under the note; Obsidian shows the property. The matching is in Rust and TypeScript both.
- **Bases:** "Add formula" is disabled in the Properties menu, and Configure view's "View options" button does nothing. `relative()`, `isType()` and regular expressions are not supported in formulas.
- **Outline:** after Collapse all, a heading edited in the note opens its branch again.
