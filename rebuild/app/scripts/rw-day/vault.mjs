#!/usr/bin/env node
// S1208 RW: the day vault for a third real-app day.
//
//   node scripts/rw-day/vault.mjs /tmp/grove-s1208-rw-<name> [today=YYYY-MM-DD]
//
// RA's day vault (scripts/ra-day-vault.mjs), reshaped the way the owner keeps his:
// daily notes in dated folders (Daily/YYYY/MM/YYYY-MM-DD), Weekly and Monthly
// review templates with a few past reviews, a drawing, and a canvas laid out as
// slides (groups joined by arrows) for presenting. <dir> is replaced.

import { execFileSync } from "node:child_process";
import { mkdir, readdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const dir = resolve(process.argv[2] ?? "");
if (!/^\/tmp\/grove-s1208-rw-[^/]+$/.test(dir)) {
  console.error("usage: node scripts/rw-day/vault.mjs /tmp/grove-s1208-rw-<name> [YYYY-MM-DD]");
  process.exit(1);
}
const today = process.argv[3] ?? "2026-12-09";
const here = dirname(fileURLToPath(import.meta.url));
execFileSync(process.execPath, [join(here, "..", "ra-day-vault.mjs"), dir, today], { stdio: "inherit" });

const put = async (path, body) => {
  await mkdir(dirname(join(dir, path)), { recursive: true });
  await writeFile(join(dir, path), body);
};

// Daily notes into Daily/YYYY/MM/, and their "[[Daily/2026-11-04]]" links by name.
for (const name of await readdir(join(dir, "Daily"))) {
  const m = /^(\d{4})-(\d{2})-\d{2}\.md$/.exec(name);
  if (!m) continue;
  await mkdir(join(dir, "Daily", m[1], m[2]), { recursive: true });
  await rename(join(dir, "Daily", name), join(dir, "Daily", m[1], m[2], name));
}
async function* walk(d) {
  for (const e of await readdir(d, { withFileTypes: true })) {
    if (e.name.startsWith(".")) continue;
    if (e.isDirectory()) yield* walk(join(d, e.name));
    else if (e.name.endsWith(".md")) yield join(d, e.name);
  }
}
for await (const f of walk(dir)) {
  const s = await readFile(f, "utf8");
  const t = s.replace(/\[\[Daily\/(\d{4}-\d{2}-\d{2})\]\]/g, "[[$1]]");
  if (t !== s) await writeFile(f, t);
}
await put(".obsidian/daily-notes.json", JSON.stringify({ folder: "Daily", format: "YYYY/MM/YYYY-MM-DD", template: "Templates/Daily", autorun: false }, null, 2));

// Review templates and past reviews.
await put("Templates/Weekly Review.md", `---
type: review
week: {{date:gggg-[W]ww}}
---
# Week {{date:ww}} review

## Wins
-

## What slipped
-

## Next week
- [ ]
`);
await put("Templates/Monthly Review.md", `---
type: review
month: {{date:YYYY-MM}}
---
# {{date:MMMM YYYY}} review

## Highlights

## Projects
- [[Grove launch]]
- [[Q1 planning]]

## Habits
| Habit | Days |
|---|---|
| Running | |
| Reading | |
`);
const PEOPLE = ["Ada Park", "Ben Ortiz", "Chen Wei", "Dana Holt", "Eli Novak", "Fern Avery"];
for (let w = 1; w <= 6; w++) {
  const d = new Date(`${today}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() - 7 * w);
  const day = d.toISOString().slice(0, 10);
  await put(`Reviews/Weekly/${day} Weekly Review.md`, `---
type: review
week: ${day}
---
# Week of ${day}

## Wins
- Shipped part of [[Grove launch]]

## What slipped
- [ ] Follow up with [[${PEOPLE[w % PEOPLE.length]}]] #followup

## Next week
- [ ] Plan [[Q1 planning]]
`);
}
await put("Reviews/Monthly/2026-11 Monthly Review.md", `---
type: review
month: 2026-11
---
# November 2026 review

## Highlights
- [[Grove launch]] beta went out.

## Projects
- [[Grove launch]]
- [[Q1 planning]]
`);

// A drawing.
const el = (id, type, x, y, w, h, extra = {}) => ({
  id, type, x, y, width: w, height: h, angle: 0, strokeColor: "#1e1e1e", backgroundColor: "transparent",
  fillStyle: "solid", strokeWidth: 2, strokeStyle: "solid", roughness: 1, opacity: 100, groupIds: [],
  frameId: null, roundness: { type: 3 }, seed: 1000 + id.length, version: 1, versionNonce: 1, isDeleted: false,
  boundElements: null, updated: 1765000000000, link: null, locked: false, ...extra,
});
await put("Notes/Shed plan.excalidraw", JSON.stringify({
  type: "excalidraw", version: 2, source: "https://excalidraw.com",
  elements: [
    el("box1", "rectangle", 100, 100, 240, 140),
    el("box2", "ellipse", 420, 120, 160, 100, { backgroundColor: "#a5d8ff" }),
    el("label1", "text", 130, 150, 180, 25, { text: "Shed floor", fontSize: 20, fontFamily: 1, textAlign: "left", verticalAlign: "top", baseline: 18, containerId: null, originalText: "Shed floor", lineHeight: 1.25, roundness: null }),
  ],
  appState: { gridSize: null, viewBackgroundColor: "#ffffff" }, files: {},
}, null, 2));

// A canvas laid out as three slides: groups joined by arrows.
const group = (id, x, label) => ({ id, type: "group", x, y: 0, width: 560, height: 360, label });
const text = (id, x, body) => ({ id, type: "text", x: x + 40, y: 60, width: 480, height: 240, text: body });
await put("Notes/Talk slides.canvas", JSON.stringify({
  nodes: [
    group("g1", 0, "Intro"), text("t1", 0, "# Grove\n\nA calm notes app."),
    group("g2", 700, "Why"), text("t2", 700, "## Why\n\n- Fast\n- Local files\n- [[Grove launch]]"),
    group("g3", 1400, "Next"), { id: "f3", type: "file", x: 1440, y: 60, width: 480, height: 240, file: "Notes/Q1 planning.md" },
  ],
  edges: [
    { id: "e1", fromNode: "g1", fromSide: "right", toNode: "g2", toSide: "left" },
    { id: "e2", fromNode: "g2", fromSide: "right", toNode: "g3", toSide: "left" },
  ],
}, null, "\t"));

await rm(join(dir, ".obsidian", "workspace.json"), { force: true });
console.log(`rw vault ready at ${dir}`);
