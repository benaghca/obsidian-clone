// Read-only YAML subset for Bases. Never stringify: unsupported YAML stays on disk.
export type Yaml = null | string | number | boolean | Yaml[] | { [key: string]: Yaml };
export const mapping = (v: Yaml | undefined): Record<string, Yaml> => v !== null && typeof v === "object" && !Array.isArray(v) ? v : {};

// Comments and map separators only count outside quoted scalars.
function boundary(text: string, marker: string) {
  let quote = "";
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (quote) {
      if (quote === '"' && ch === "\\") i++;
      else if (ch === quote) {
        if (quote === "'" && text[i + 1] === "'") i++;
        else quote = "";
      }
    } else if ((ch === '"' || ch === "'") && (i === 0 || !/[\w]/.test(text[i - 1]))) {
      // A quote opens a value only where one starts. Later in a plain value (`The '90s`) an unpaired one is a letter.
      if (/(?:^|[:,\-[{])\s*$/.test(text.slice(0, i)) || text.includes(ch, i + 1)) quote = ch;
    }
    else if (ch === marker && (marker === "," || (marker === "#" ? i === 0 || /\s/.test(text[i - 1]) : i + 1 === text.length || /\s/.test(text[i + 1])))) return i;
  }
  if (quote) throw Error("Unclosed quoted value");
  return -1;
}
function scalar(raw: string): Yaml {
  const v = raw.trim();
  if (v.startsWith('"')) {
    try { const s = JSON.parse(v); if (typeof s === "string") return s; } catch { /* readable error below */ }
    throw Error("Invalid double-quoted value");
  }
  if (v.startsWith("'")) {
    if (!/^'(?:[^']|'')*'$/.test(v)) throw Error("Invalid single-quoted value");
    return v.slice(1, -1).replace(/''/g, "'");
  }
  if (v === "[]") return [];
  if (/^\[.*\]$/.test(v)) {
    const out: Yaml[] = []; let rest = v.slice(1, -1);
    while (rest.trim()) { const comma = boundary(rest, ","); out.push(scalar(comma < 0 ? rest : rest.slice(0, comma))); if (comma < 0) break; rest = rest.slice(comma + 1); }
    return out;
  }
  if (/^\{\s*\}$/.test(v)) return {};
  if (/^[\[\]{}&*!|>%@`]/.test(v) || boundary(v, ":") >= 0) throw Error("Unsupported YAML value");
  if (!v || /^(null|~)$/i.test(v)) return null;
  if (/^(true|false)$/i.test(v)) return v.toLowerCase() === "true";
  if (/^-?(?:0|[1-9]\d*)(?:\.\d+)?$/.test(v)) return Number(v);
  return v;
}
/** A `key: |-` or `- >` line: the block scalar it opens (what Obsidian writes for a formula of several lines). */
const BLOCK = /(?:^-|:)\s+([|>])(?:([+-])([1-9])?|([1-9])([+-])?)?$/;
const depthOf = (row: string) => row.length - row.trimStart().length;
/** How far past its dash an item's inline key starts (`-   name: x`: 4), where its mapping's other keys go too; 0 if none does. */
const inlineKey = (body: string) => { const dash = /^-\s+/.exec(body)?.[0].length ?? 0; return dash && boundary(body.slice(dash), ":") >= 0 ? dash : 0; };
/** The block scalar a line opens, if one: its header, and the column of its key. Its text is every line under it deeper than that, blank ones included. */
function blockAt(body: string, indent: number) {
  const header = BLOCK.exec(body);
  return header && { header, key: indent + inlineKey(body) };
}
/** A line without its comment. */
const uncommented = (raw: string) => { const comment = boundary(raw, "#"); return (comment < 0 ? raw : raw.slice(0, comment)).trimEnd(); };
/** The key a line writes from its first column, read as `readYaml` reads it (`name:old: x` writes `name:old`); null if none. */
export function keyOf(line: string): string | null {
  try {
    const text = uncommented(line.replace(/^\uFEFF/, "")), colon = /^\s/.test(text) ? -1 : boundary(text, ":");
    const key = colon < 1 ? null : scalar(text.slice(0, colon));
    return typeof key === "string" ? key : null;
  } catch { return null; }
}
/** A line that starts (`---`) or ends (`...`) a YAML document, a comment aside. */
const MARKER = /^(---|\.\.\.)(?:\s+#.*)?\s*$/;
/** Where a file's one document is: its first line, after a `---`, and the line after its last, a `...` or the end of the file. */
export function documentLines(lines: readonly string[]): [top: number, bottom: number] {
  let top = 0;
  for (let i = 0; i < lines.length; i++) {
    const mark = MARKER.exec(lines[i].replace(/^\uFEFF/, ""))?.[1];
    if (mark === "...") return [top, i];
    if (mark && !top) top = i + 1;
  }
  return [top, lines.length];
}
/** A `views:` line that holds an empty list or a null on it, without that value and with its comment, for views to go under; null if it holds none. */
export function emptied(line: string): string | null {
  const bare = line.replace(/\r?\n$/, ""), text = uncommented(bare), colon = boundary(text, ":"), value = text.slice(colon + 1).trim();
  if (colon < 0 || !value) return null;
  const read = scalar(value);
  return read === null || Array.isArray(read) && !read.length ? text.slice(0, colon + 1) + bare.slice(text.length) : null;
}
/** A list item's line without the empty mapping or null it holds (`- {} # mine`), for keys to go under; any other line as it is. */
export const openedItem = (line: string) => line.replace(/^( *-)\s+(?:\{\s*\}|null|~)(?=\s*$|\s+#)/i, "$1");
/**
 * Which of a file's lines are the text of a block scalar, where `#` starts no comment and a blank line may count:
 * the blank lines at its end are the value's only under `|+` and `>+`.
 */
export function blockLines(lines: readonly string[]): ReadonlySet<number> {
  const inside = new Set<number>();
  for (let n = 0; n < lines.length; n++) {
    let open: ReturnType<typeof blockAt> = null;
    try { const text = uncommented(lines[n].replace(/^\uFEFF/, "")); open = blockAt(text.trimStart(), depthOf(text)); } catch { /* a line readYaml refuses opens nothing */ }
    if (!open) continue;
    let end = n;
    for (let i = n + 1; i < lines.length && (!lines[i].trim() || depthOf(lines[i]) > open.key); i++) if (lines[i].trim() || open.header[0].includes("+")) end = i;
    while (n < end) inside.add(++n);
  }
  return inside;
}
/** The lines under a `|` or `>`, as YAML reads them: `|` keeps the line breaks, `>` folds single ones into spaces. */
function blockScalar(rows: string[], indent: number, folded: boolean, chomp: string): string {
  const lines = rows.map(row => row.slice(indent));
  let count = lines.length;
  while (count && !lines[count - 1].trim()) count--;
  const body = lines.slice(0, count), trailing = lines.length - count;
  let text = "";
  body.forEach((line, i) => {
    if (!i) { text = line; return; }
    const before = body[i - 1], spaced = (l: string) => /^\s/.test(l);
    // A folded break is a space; blank lines are kept breaks, and so are breaks around more-indented lines.
    if (!folded || spaced(line) || spaced(before)) text += "\n" + line;
    else if (!line) text += "\n";
    else text += (before ? " " : "") + line;
  });
  return text + (chomp === "-" || !count && chomp !== "+" ? "" : "\n".repeat(chomp === "+" ? trailing + (count ? 1 : 0) : 1));
}
export function readYaml(source: string): Record<string, Yaml> {
  const lines: { indent: number; text: string; line: number }[] = [];
  if (source.length > 1_000_000) throw Error("Base file is too large");
  const raws = source.replace(/^\uFEFF/, "").split(/\r?\n/);
  // The end of the file is not a line.
  if (raws.length > 1 && !raws[raws.length - 1]) raws.pop();
  let started = false, ended = false;
  for (let n = 0; n < raws.length; n++) {
    const raw = raws[n];
    if (/^ *\t/.test(raw)) throw Error(`Tabs in indentation at line ${n + 1}`);
    const text = uncommented(raw);
    if (!text.trim()) continue;
    if (text === "...") { ended = true; continue; }
    if (ended) throw Error(`Text after the end of the YAML document at line ${n + 1}`);
    if (text === "---") {
      if (started || lines.length) throw Error(`A second YAML document starts at line ${n + 1}`);
      started = true; continue;
    }
    if (/^(?:---|\.\.\.)\s/.test(text)) throw Error(`Unsupported text beside a document marker at line ${n + 1}`);
    const indent = depthOf(text), line = n + 1;
    let body = text.trimStart();
    const open = blockAt(body, indent);
    if (open) {
      const { header: block, key } = open;
      const rows: string[] = [];
      let width = Number(block[3] ?? block[4] ?? 0) && key + Number(block[3] ?? block[4]);
      while (n + 1 < raws.length) {
        const next = raws[n + 1];
        if (next.trim()) {
          if (depthOf(next) <= key) break;
          width ||= depthOf(next);
          if (depthOf(next) < width) throw Error(`Unexpected indentation at line ${n + 2}`);
        }
        rows.push(next); n++;
      }
      body = body.slice(0, block.index + block[0].search(/[|>]/)) + JSON.stringify(blockScalar(rows, width, block[1] === ">", block[2] ?? block[5] ?? ""));
    }
    // A list's inline mapping starts at the same indentation as its following keys.
    const inline = inlineKey(body);
    if (inline) {
      lines.push({ indent, text: "-", line }, { indent: indent + inline, text: body.slice(inline), line });
    } else lines.push({ indent, text: body, line });
  }
  let at = 0;
  function block(indent: number, depth: number, sameLevel = false): Yaml {
    if (depth > 40) throw Error("YAML nesting is too deep");
    const list = /^-(\s|$)/.test(lines[at].text);
    const result: Yaml[] | Record<string, Yaml> = list ? [] : Object.create(null);
    while (at < lines.length && lines[at].indent === indent) {
      const row = lines[at++];
      if (list) {
        // The next key of the mapping this list sits in, at the same indentation.
        if (!/^-(\s|$)/.test(row.text)) { if (!sameLevel) throw Error(`Expected list at line ${row.line}`); at--; break; }
        const value = row.text.slice(1).trim();
        (result as Yaml[]).push(value ? scalar(value) : at < lines.length && lines[at].indent > indent ? block(lines[at].indent, depth + 1) : null);
      } else {
        const colon = boundary(row.text, ":");
        if (colon < 1) throw Error(`Expected key: value at line ${row.line}`);
        const key = scalar(row.text.slice(0, colon));
        if (typeof key !== "string" || Object.hasOwn(result, key)) throw Error(`Invalid or duplicate key at line ${row.line}`);
        const value = row.text.slice(colon + 1).trim();
        // A key's list may sit at the key's own indentation, as well as deeper.
        const nested = at < lines.length && (lines[at].indent > indent || lines[at].indent === indent && /^-(\s|$)/.test(lines[at].text));
        (result as Record<string, Yaml>)[key] = value ? scalar(value) : nested ? block(lines[at].indent, depth + 1, lines[at].indent === indent) : null;
      }
      if (at < lines.length && lines[at].indent > indent) throw Error(`Unexpected indentation at line ${lines[at].line}`);
    }
    return result;
  }
  if (!lines.length) return {};
  if (lines[0].indent) throw Error("Expected an unindented mapping");
  const out = block(0, 0);
  if (at !== lines.length || Array.isArray(out)) throw Error("Expected a base mapping");
  return mapping(out);
}
