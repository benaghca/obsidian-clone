#!/usr/bin/env node
// S1208 SB: RA's daily-driver vault (scripts/ra-day-vault.mjs) plus one note for the flows the
// fourth real-app day covered: Notes/Weekly digest.md, with embeds of a whole note and of a
// section, a folded callout with a nested one, inline and block math, and footnotes.
//
//   node scripts/sb-day-vault.mjs /tmp/grove-s1208-<round>-<name> [today=YYYY-MM-DD]
//
// <dir> is replaced. It must be SB's or SK's scratch, /tmp/grove-s1208-sb-* or
// /tmp/grove-s1208-sk-*, directly in /tmp and not a symlink: other rounds' scratch is theirs.

import { execFileSync } from "node:child_process";
import { existsSync, lstatSync } from "node:fs";
import { writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const dir = resolve(process.argv[2] ?? "");
if (!/^\/tmp\/grove-s1208-(sb|sk)-[A-Za-z0-9._-]+$/.test(dir) || (existsSync(dir) && !lstatSync(dir).isDirectory())) {
  console.error("usage: node scripts/sb-day-vault.mjs /tmp/grove-s1208-{sb,sk}-<name> [YYYY-MM-DD] (a directory, not a symlink)");
  process.exit(1);
}
const today = process.argv[3] ?? "2026-12-08";
execFileSync(process.execPath, [fileURLToPath(new URL("./ra-day-vault.mjs", import.meta.url)), dir, today], { stdio: "inherit" });

await writeFile(join(dir, "Notes/Weekly digest.md"), `---
tags:
  - review
---
# Weekly digest

The week in one page. Main project:

![[Grove launch]]

Only the plan:

![[Grove launch#Plan]]

One section of another note:

![[Rust ownership#Why it matters]]

> [!tip]- Folded tip
> Hidden until opened. Inline math $e^{i\\pi} + 1 = 0$ and a footnote.[^w]
> > [!warning] Nested
> > Two levels deep.

$$
\\int_0^1 x^2\\,dx = \\frac{1}{3}
$$

Inline footnote here.^[Written inline.] And a plain one.[^p]

[^w]: Footnote from a callout.
[^p]: A plain footnote.
`);
console.log(`${dir}: added Notes/Weekly digest.md`);
