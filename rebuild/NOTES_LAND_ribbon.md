# Land: ribbon (Create new base button)

Branch rebuild/land-ribbon, started from main 770e63d. `git merge main`: already up to date (main had not moved), so no merge commit and no conflicts.

## Change
- src/main.ts RIBBON: "Create new base" (command `bases:new-file`, icon `table`) right after "Create new canvas". Order now: quick switcher, graph, new canvas, new base, today's daily note, insert template, command palette, then the drawing plugin button.
- Bases has no core plugin switch (not in CORE_PLUGINS / settings/plugins.ts), so the button is not gated, like Canvas.
- Comment: dropped "(Bases comes later)"; it now says Bases and Canvas have no switch.
- Settings → Appearance → Ribbon lists the new button automatically (it reads RIBBON).

## Tests
- New scripts/test-ribbon.mjs (in `npm test` right after test-canvas.mjs): order and labels, table icon, clicking makes and opens Untitled.base with one table view, right-click ribbon menu lists it in order and checked, unchecking hides it and is remembered, re-checking shows it, and with Graph view off the base button stays.
- scripts/test-canvas.mjs: its ribbon order list now includes "Create new base".

## Checks
- tsc --noEmit: pass.
- Full npm test: pass (exit 0; vitest 118 files / 1835 tests; 3433 PASS lines). Graph feel known gap still reported, not enforced: p95 33.4 ms, max 33.4 ms, 62/182 frames over 20 ms.
- npm run audit:offline: build passes, the audit fails on 2 files this branch does not touch (src/editor/embeds.ts and src/shell/pane.ts make PDF iframes; the rule allows only src/editor/webEmbed.ts). Same on main 770e63d. Not fixed here.
- cargo: not run, no Rust changes.
- Generated screenshots and fixtures rewritten by the test run were restored with git checkout.
