// Adds the S1208 survey's big files to a gen-vault.mjs scratch vault: a 5,000-line note
// with math and footnotes, a 3,000-card/4,000-edge canvas and a table base.
// Only into a private scratch layout: <dir> (and the config's directory) must be canonical
// directories you own inside a /tmp/grove-s1208-sm-* directory of mode 700 that you own,
// with no directory on the way writable by anyone else. /tmp is sticky, so no other user
// can rename that top directory, and none can reach below it, so the directories checked
// here are the ones the files are created in. Files are created only as new: O_EXCL
// refuses any existing name (a symlink, or a hard link to a file elsewhere), so no
// existing inode is ever written.
//
//   node scripts/real-app-vault.mjs <vault> [config.json]
//
// With a config path, also writes Grove's config naming the vault, serialized as JSON.
import { constants, lstatSync, realpathSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
const [dir = "", config] = process.argv.slice(2);
function scratch(path) {
  const top = /^\/tmp\/grove-s1208-sm-[^/]+/.exec(path)?.[0];
  if (!top || realpathSync(path) !== path) return false;
  const own = (p) => { const s = lstatSync(p); return s.isDirectory() && s.uid === process.getuid() && (s.mode & 0o022) === 0; };
  if (!own(top) || (lstatSync(top).mode & 0o077) !== 0) return false;
  for (let p = path; p.length > top.length; p = dirname(p)) if (!own(p)) return false;
  return true;
}
if (!scratch(dir)) throw new Error("scratch vault only: a canonical directory you own inside a private (mode 700) /tmp/grove-s1208-sm-* directory");
if (config !== undefined && !scratch(dirname(config))) throw new Error("config must go in a directory you own inside a private (mode 700) /tmp/grove-s1208-sm-* directory");
const create = (path, text) => writeFileSync(path, text, { flag: constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW });
const write = (name, text) => create(`${dir}/${name}`, text);
const lines = [];
for (let i = 0; i < 5000; i++) {
  if (i % 50 === 0) lines.push(`## Section ${i / 50}`);
  else if (i % 37 === 0) lines.push("$$", `\\int_0^${i} x^2 \\, dx = \\frac{${i}^3}{3}`, "$$");
  else if (i % 23 === 0) lines.push(`[^f${i}]: Footnote ${i} with $a_${i}$ math.`);
  else lines.push(`Line ${i} has inline $e^{i\\pi} + ${i} = 0$ math and a note[^f${i - (i % 23)}] and [[river stone ${i}]].`);
}
write("Long math.md", lines.join("\n") + "\n");
write("Lazy.md", "# Shared note\noriginal\n");
write("Big.canvas", JSON.stringify({ nodes: Array.from({ length: 3000 }, (_, i) => ({ id: `n${i}`, type: i % 5 ? "text" : "file", ...(i % 5 ? { text: `## Card ${i}\n**body** [[Welcome]]` } : { file: "Lazy.md" }), x: (i % 60) * 280, y: Math.floor(i / 60) * 190, width: 250, height: 160 })), edges: Array.from({ length: 4000 }, (_, i) => ({ id: `e${i}`, fromNode: `n${i % 3000}`, toNode: `n${(i * 7 + 1) % 3000}`, color: String((i % 6) + 1), label: i % 25 === 0 ? "edge" : undefined })) }));
write("Big.base", "views:\n  - type: table\n    name: All\n    order:\n      - file.name\n      - status\n      - file.mtime\n");
if (config !== undefined) create(config, JSON.stringify({ vault: dir }));
