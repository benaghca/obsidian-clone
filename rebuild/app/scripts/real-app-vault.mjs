// Adds the S1208 survey's big files to a gen-vault.mjs scratch vault: a 5,000-line note
// with math and footnotes, a 3,000-card/4,000-edge canvas and a table base.
// Only into a real directory of this round's scratch (/tmp/grove-s1208-sm-*), never through a symlink.
import { constants, lstatSync, realpathSync, writeFileSync } from "node:fs";
const dir = process.argv[2] ?? "";
if (!/^\/tmp\/grove-s1208-sm-[^/]/.test(dir) || realpathSync(dir) !== dir || !lstatSync(dir).isDirectory() || lstatSync(dir).uid !== process.getuid())
  throw new Error("scratch vault only: an absolute, symlink-free /tmp/grove-s1208-sm-* directory you own");
const write = (name, text) => writeFileSync(`${dir}/${name}`, text, { flag: constants.O_WRONLY | constants.O_CREAT | constants.O_TRUNC | constants.O_NOFOLLOW });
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
