#!/usr/bin/env node
// S1208 SB (from RA): a deterministic "daily driver" vault for walking a real day in the Tauri app.
//
//   node scripts/sb-day-vault.mjs <dir> [today=YYYY-MM-DD]
//
// Shaped like a working daily vault: Inbox, Daily, People, Notes, Templates, Attachments,
// a .obsidian/ with daily-notes, templates and app settings pointing at those folders, a
// daily-note template, and ~300 notes with links, tags, properties, tasks, callouts,
// tables, code, math, footnotes, images, a canvas and a base. <dir> is replaced and must
// sit under /tmp/grove-s1208-sb-*.

import { mkdir, rm, writeFile } from "node:fs/promises";
import { deflateSync } from "node:zlib";
import { dirname, join, resolve } from "node:path";

const dir = resolve(process.argv[2] ?? "");
if (!/^\/tmp\/grove-s1208-sb-[^/]+$/.test(dir)) {
  console.error("usage: node scripts/sb-day-vault.mjs /tmp/grove-s1208-sb-<name> [YYYY-MM-DD]");
  process.exit(1);
}
const today = process.argv[3] ?? "2026-12-08";

const PEOPLE = ["Ada Park", "Ben Ortiz", "Chen Wei", "Dana Holt", "Eli Novak", "Fern Avery", "Gus Moreau", "Hana Sato", "Ivo Brandt", "June Okafor", "Kai Lund", "Lena Varga"];
const PROJECTS = ["Grove launch", "Q1 planning", "Search rewrite", "Hiring loop", "Garden shed", "Tax prep", "Reading list", "Home network", "Conference talk", "Onboarding guide"];
const TOPICS = ["Rust ownership", "CRDT basics", "Spaced repetition", "Sourdough", "Bayes rule", "Fourier series", "Habit loops", "Zettelkasten", "Typography", "Compost", "Sleep hygiene", "Running form", "Git internals", "SQLite WAL", "Color theory", "Negotiation", "Deep work", "Stoicism", "Bird calls", "Wood joinery"];
const TAGS = ["work", "home", "idea", "reading", "meeting", "followup", "health", "learning", "project/grove", "project/q1", "someday"];
const STATUS = ["todo", "doing", "done", "blocked"];

const files = new Map();
const put = (path, body) => files.set(path, body);
const pick = (arr, i) => arr[((i % arr.length) + arr.length) % arr.length];

function dayString(offset) {
  const d = new Date(`${today}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + offset);
  return d.toISOString().slice(0, 10);
}

// A small solid PNG with a stripe so it is visibly an image.
function png(w, h, [r, g, b]) {
  const crcTable = Array.from({ length: 256 }, (_, n) => {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    return c >>> 0;
  });
  const crc = (buf) => {
    let c = 0xffffffff;
    for (const x of buf) c = crcTable[(c ^ x) & 0xff] ^ (c >>> 8);
    return (c ^ 0xffffffff) >>> 0;
  };
  const chunk = (type, data) => {
    const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
    const td = Buffer.concat([Buffer.from(type), data]);
    const c = Buffer.alloc(4); c.writeUInt32BE(crc(td));
    return Buffer.concat([len, td, c]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4); ihdr[8] = 8; ihdr[9] = 2;
  const raw = Buffer.alloc((w * 3 + 1) * h);
  for (let y = 0; y < h; y++) {
    raw[y * (w * 3 + 1)] = 0;
    for (let x = 0; x < w; x++) {
      const o = y * (w * 3 + 1) + 1 + x * 3;
      const stripe = Math.floor((x + y) / 16) % 2 === 0;
      raw[o] = stripe ? r : 255 - r; raw[o + 1] = stripe ? g : 255 - g; raw[o + 2] = stripe ? b : 255 - b;
    }
  }
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk("IHDR", ihdr), chunk("IDAT", deflateSync(raw)), chunk("IEND", Buffer.alloc(0))]);
}

// .obsidian settings, pointing at the folders.
put(".obsidian/app.json", JSON.stringify({ newFileLocation: "folder", newFileFolderPath: "Inbox", attachmentFolderPath: "Attachments", alwaysUpdateLinks: true, promptDelete: false, showLineNumber: false, readableLineLength: true }, null, 2));
put(".obsidian/daily-notes.json", JSON.stringify({ folder: "Daily", format: "YYYY-MM-DD", template: "Templates/Daily", autorun: false }, null, 2));
put(".obsidian/templates.json", JSON.stringify({ folder: "Templates", dateFormat: "YYYY-MM-DD", timeFormat: "HH:mm" }, null, 2));
put(".obsidian/core-plugins.json", JSON.stringify(["file-explorer", "global-search", "switcher", "graph", "backlink", "canvas", "outgoing-link", "tag-pane", "page-preview", "daily-notes", "templates", "note-composer", "command-palette", "editor-status", "bookmarks", "outline", "word-count", "file-recovery", "bases"], null, 2));
put(".obsidian/appearance.json", JSON.stringify({ theme: "obsidian" }, null, 2));

// Templates.
put("Templates/Daily.md", `---
date: {{date}}
tags:
  - daily
---
# {{date:dddd, MMMM D, YYYY}}

## Plan
- [ ]\x20

## Log
- {{time}}\x20

## Notes

`);
put("Templates/Meeting.md", `---
type: meeting
date: {{date}}
attendees: []
---
# {{title}}

## Agenda
-

## Actions
- [ ]\x20
`);
put("Templates/Person.md", `---
type: person
role:
company:
---
# {{title}}

## Notes
`);

// People.
PEOPLE.forEach((name, i) => {
  put(`People/${name}.md`, `---
type: person
role: ${pick(["Engineer", "Designer", "PM", "Manager", "Friend", "Neighbor"], i)}
company: ${pick(["Acme", "Northwind", "Initech", "self"], i)}
tags:
  - person
---
# ${name}

Met through [[${pick(PROJECTS, i)}]]. Works with [[${pick(PEOPLE, i + 1)}]] and [[${pick(PEOPLE, i + 5)}]].

## Notes
- Prefers ${pick(["email", "chat", "calls", "async docs"], i)} for updates.
- Interested in [[${pick(TOPICS, i)}]] and [[${pick(TOPICS, i + 7)}]].
- Birthday in ${pick(["March", "July", "October", "January"], i)}.

## Open threads
- [ ] Send ${pick(["the draft", "the slides", "the invoice", "book recommendation"], i)} #followup
- [x] Intro to [[${pick(PEOPLE, i + 3)}]]
`);
});

// Topic and project notes.
TOPICS.forEach((topic, i) => {
  const extras = [];
  if (i % 4 === 0) extras.push(`> [!note] Key idea\n> ${topic} is easier to remember with an example. See [[${pick(TOPICS, i + 1)}]].`);
  if (i % 4 === 1) extras.push(`| Term | Meaning |\n| --- | --- |\n| ${topic.split(" ")[0]} | the core of [[${topic}]] |\n| Practice | daily, small |\n| Source | [[${pick(TOPICS, i + 2)}]] |`);
  if (i % 4 === 2) extras.push("```rust\nfn main() {\n    let v = vec![1, 2, 3];\n    let s: i32 = v.iter().sum();\n    println!(\"{s}\");\n}\n```");
  if (i % 4 === 3) extras.push(`The relation is $e^{i\\pi} + 1 = 0$ and more generally\n\n$$\n\\hat f(\\xi) = \\int_{-\\infty}^{\\infty} f(x)\\, e^{-2\\pi i x \\xi}\\, dx\n$$`);
  put(`Notes/${topic}.md`, `---
tags:
  - learning
  - ${pick(TAGS, i)}
status: ${pick(STATUS, i)}
rating: ${(i % 5) + 1}
---
# ${topic}

Notes on ${topic.toLowerCase()}. Related: [[${pick(TOPICS, i + 3)}]], [[${pick(TOPICS, i + 11)}|a cousin idea]] and [[${pick(PROJECTS, i)}#Plan]].

${extras.join("\n\n")}

## Why it matters
Working on ${topic.toLowerCase()} pays off over months, not days.[^${i}] #${pick(TAGS, i + 2)}

## Questions
- [ ] What is the simplest example?
- [ ] Who else knows this well? Maybe [[${pick(PEOPLE, i)}]].

[^${i}]: From a conversation with ${pick(PEOPLE, i + 2)}.
`);
});
PROJECTS.forEach((p, i) => {
  put(`Notes/${p}.md`, `---
type: project
status: ${pick(STATUS, i)}
owner: "[[${pick(PEOPLE, i)}]]"
due: ${dayString(7 + i * 3)}
tags:
  - project
---
# ${p}

## Plan
1. Scope with [[${pick(PEOPLE, i + 1)}]]
2. Draft in [[${pick(TOPICS, i)}]]
3. Review

## Tasks
- [ ] Write the outline #${pick(TAGS, i)}
- [ ] Book time with [[${pick(PEOPLE, i + 2)}]]
- [x] Collect references

![[diagram-${i % 4}.png]]
`);
});

// Attachments.
const colors = [[46, 125, 50], [21, 101, 192], [198, 40, 40], [245, 127, 23]];
colors.forEach((c, i) => put(`Attachments/diagram-${i}.png`, png(240, 160, c)));

// Daily notes for the past 60 days (not today).
for (let d = 60; d >= 1; d--) {
  const day = dayString(-d);
  const i = d;
  put(`Daily/${day}.md`, `---
date: ${day}
tags:
  - daily
mood: ${pick(["good", "ok", "tired", "great"], i)}
---
# ${day}

## Plan
- [${i % 3 ? "x" : " "}] Review [[${pick(PROJECTS, i)}]]
- [ ] Reply to [[${pick(PEOPLE, i)}]] #followup
- [x] Read 20 pages of [[${pick(TOPICS, i)}]]

## Log
- 09:${String(i % 60).padStart(2, "0")} Standup. Blocked on ${pick(["review", "access", "a decision", "nothing"], i)}.
- 11:30 Met [[${pick(PEOPLE, i + 4)}]] about [[${pick(PROJECTS, i + 2)}]].
- 15:00 Deep work on ${pick(TOPICS, i + 1).toLowerCase()}. #${pick(TAGS, i)}

## Notes
${pick(["Felt focused today.", "Too many meetings.", "Good progress on the outline.", "Spent the afternoon debugging.", "Quiet day, mostly reading."], i)} See also [[Daily/${dayString(-d - 1)}]].
`);
}

// Meeting notes and inbox items to reach a few hundred notes.
for (let i = 0; i < 140; i++) {
  const day = dayString(-(i % 60) - 1);
  const title = `${day} ${pick(PROJECTS, i)} sync ${i}`;
  put(`Notes/Meetings/${title}.md`, `---
type: meeting
date: ${day}
attendees:
  - "[[${pick(PEOPLE, i)}]]"
  - "[[${pick(PEOPLE, i + 3)}]]"
status: ${pick(STATUS, i)}
---
# ${pick(PROJECTS, i)} sync

## Agenda
- Status of [[${pick(PROJECTS, i)}]]
- Risks: ${pick(["timeline", "budget", "scope", "staffing"], i)}

## Notes
${pick(PEOPLE, i)} said the ${pick(["draft", "build", "plan", "estimate"], i)} needs another pass. We agreed to ${pick(["cut scope", "add a week", "pair on it", "ask for help"], i)}.

## Actions
- [ ] ${pick(PEOPLE, i + 3)}: send notes #followup
- [${i % 2 ? "x" : " "}] Update [[${pick(TOPICS, i)}]]
`);
}
for (let i = 0; i < 40; i++) {
  put(`Inbox/Idea ${i + 1} - ${pick(TOPICS, i * 3)}.md`, `Quick capture about ${pick(TOPICS, i * 3).toLowerCase()}. #idea #${pick(TAGS, i)}\n\n- Link to [[${pick(TOPICS, i)}]]?\n- Ask [[${pick(PEOPLE, i)}]]\n`);
}

// A long note for typing-latency checks (~2,000 lines).
{
  const lines = ["---", "tags:", "  - long", "---", "# Long reference note", ""];
  for (let s = 0; s < 120; s++) {
    lines.push(`## Section ${s + 1}`, "");
    for (let p = 0; p < 12; p++) {
      lines.push(`- Point ${s + 1}.${p + 1}: ${pick(TOPICS, s + p)} relates to [[${pick(TOPICS, s * 3 + p)}]] with $x_${p}^2$ and #${pick(TAGS, p)}`);
    }
    if (s % 10 === 0) lines.push("", "```js", `const s${s} = [${s}, ${s + 1}].map((x) => x * 2);`, "```");
    lines.push("");
  }
  put("Notes/Long reference.md", lines.join("\n"));
}

// A canvas and a base.
put("Notes/Week board.canvas", JSON.stringify({
  nodes: [
    { id: "n1", type: "text", text: "# This week\n- ship\n- rest", x: -400, y: -200, width: 260, height: 160 },
    { id: "n2", type: "file", file: "Notes/Grove launch.md", x: -80, y: -200, width: 360, height: 300 },
    { id: "n3", type: "file", file: "Attachments/diagram-1.png", x: 340, y: -200, width: 240, height: 160 },
    { id: "g1", type: "group", label: "People", x: -420, y: 160, width: 700, height: 220 },
    { id: "n4", type: "file", file: "People/Ada Park.md", x: -400, y: 190, width: 300, height: 160 },
    { id: "n5", type: "text", text: "Ask about [[Q1 planning]]", x: -60, y: 200, width: 300, height: 100, color: "4" },
  ],
  edges: [
    { id: "e1", fromNode: "n1", fromSide: "right", toNode: "n2", toSide: "left" },
    { id: "e2", fromNode: "n4", fromSide: "right", toNode: "n5", toSide: "left", label: "follow up" },
  ],
}, null, "\t"));
put("Notes/Projects.base", `filters:
  and:
    - file.inFolder("Notes")
    - type == "project"
properties:
  note.status:
    displayName: Status
views:
  - type: table
    name: All projects
    order:
      - file.name
      - status
      - owner
      - due
  - type: board
    name: By status
    groupBy:
      property: status
      direction: ASC
    order:
      - file.name
      - owner
`);

// SB additions: note embeds (whole note, heading, block), nested callouts, footnotes and
// math in one note, and a note that is linked to from a Daily entry for backlinks.
put("Notes/Weekly digest.md", `---
tags:
  - review
---
# Weekly digest

The week in one page. Main project:

![[Grove launch]]

Only the plan:

![[Grove launch#Plan]]

A key block:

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

await rm(dir, { recursive: true, force: true });
for (const [path, body] of files) {
  const full = join(dir, path);
  await mkdir(dirname(full), { recursive: true });
  await writeFile(full, body);
}
const notes = [...files.keys()].filter((p) => p.endsWith(".md")).length;
console.log(`${dir}: ${files.size} files, ${notes} notes, today ${today}`);
