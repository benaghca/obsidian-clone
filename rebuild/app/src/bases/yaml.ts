// Read-only YAML subset for Bases. Never stringify: unsupported YAML stays on disk.
export type Yaml = null | string | number | boolean | Yaml[] | { [key: string]: Yaml };
export const mapping = (v: Yaml | undefined): Record<string, Yaml> => v !== null && typeof v === "object" && !Array.isArray(v) ? v : {};

// Comments and map separators only count outside quoted scalars.
function boundary(text: string, marker: string) {
  let quote = "", start = true, flow = marker === ",";
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (quote) {
      if (quote === '"' && ch === "\\") i++;
      else if (ch === quote) {
        if (quote === "'" && text[i + 1] === "'") i++;
        else quote = "";
      }
      continue;
    }
    if (/\s/.test(ch)) continue;
    const colon = ch === ":" && (i + 1 === text.length || /\s/.test(text[i + 1]));
    if (ch === marker && (marker === "," || colon || (ch === "#" && (i === 0 || /\s/.test(text[i - 1]))))) return i;
    // Commas only separate flow items. A dash inside a plain scalar is literal too.
    if (start && (ch === '"' || ch === "'")) quote = ch;
    if (start && ch === "[") flow = true;
    start = colon || (flow && ch === ",") || (start && (ch === "[" || (ch === "-" && /\s/.test(text[i + 1]))));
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
/** The block scalar a line opens, if one: its header, and the column of its key. */
function blockAt(body: string, indent: number) {
  const header = BLOCK.exec(body);
  return header && { header, key: indent + inlineKey(body) };
}
const spaces = (row: string) => /^ */.exec(row)![0].length;
/**
 * Which lines from `first` on are the text of the block scalar `open`, for reading and for editing alike: those up to `end`,
 * the blank ones after `last` being its end. Its text begins at column `width`, which the header gives (`|2`) or the first
 * line that isn't spaces alone. A line less deep than that, a comment too, is no longer the scalar's; a `#` as deep is its text.
 */
function scalarLines(lines: readonly string[], first: number, open: NonNullable<ReturnType<typeof blockAt>>) {
  const { header, key } = open, given = Number(header[3] ?? header[4] ?? 0);
  let width = given && key + given, end = first, last = first;
  for (; end < lines.length; end++) {
    const row = lines[end].replace(/\r?\n$/, ""), depth = spaces(row);
    // White space past the text's column is text, and so is any but a space that would be its first.
    if (!row.trim() && !(depth >= (width || key + 1) && row.length > (width || depth))) continue;
    if (depth <= key || depth < width) break;
    width ||= depth;
    last = end + 1;
  }
  return { width, end, last };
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
    const { end, last } = scalarLines(lines, n + 1, open), to = open.header[0].includes("+") ? end : last;
    while (n + 1 < to) inside.add(++n);
  }
  return inside;
}
/** The lines under a `|` or `>`, as YAML reads them: `|` keeps the line breaks, `>` folds single ones into spaces. */
function blockScalar(rows: string[], width: number, folded: boolean, chomp: string): string {
  const lines = rows.map(row => width && (row.trim() || spaces(row) >= width) ? row.slice(width) : "");
  let count = lines.length;
  while (count && !lines[count - 1]) count--;
  const trailing = lines.length - count, spaced = (line: string) => /^[ \t]/.test(line);
  let text = "", before: string | null = null, breaks = 0;
  for (const line of lines.slice(0, count)) {
    if (line) {
      // A folded break is a space, and blank lines are kept breaks; those around more-indented lines are all kept.
      const fold = folded && before !== null && !spaced(line) && !spaced(before);
      text += (fold && breaks === 1 ? " " : "\n".repeat(fold ? breaks - 1 : breaks)) + line;
      before = line; breaks = 0;
    }
    breaks++;
  }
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
      const { header: block } = open, { width, end } = scalarLines(raws, n + 1, open), rows = raws.slice(n + 1, end);
      n = end - 1;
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
