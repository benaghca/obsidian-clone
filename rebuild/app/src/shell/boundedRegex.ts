// A step-bounded matcher for the regular expressions Grove runs in the browser.
// It is a Pike VM (one thread list per input position), so a pattern such as
// `(a+)+b|c` stays linear in the text. It is not JavaScript's `RegExp`.
// Lookaround and backreferences never reach here; the caller reports those.
//
// Without `u`, `\w` `\d` `\s` and their inverses are ASCII, inside a class and
// outside one, matching the native translator. `.` and `[^x]` still consume one
// code unit, so a haystack of scalars cannot split a character.

const STEP_BUDGET = 2_000_000;

export interface RegexSpan {
  from: number;
  to: number;
}

export interface BoundedRegex {
  test(hay: string): boolean;
  /** Non-empty, non-overlapping matches. Indexes are UTF-16 code units. */
  spans(hay: string): RegexSpan[];
}

interface Flags {
  i: boolean;
  m: boolean;
  s: boolean;
}

type Atom =
  | { k: "char"; ch: string }
  | { k: "dot" }
  | { k: "any" }
  | { k: "class"; neg: boolean; items: ClassItem[] }
  | { k: "anchor"; kind: "start" | "end" | "bound" | "notbound" };

type ClassItem =
  | { k: "range"; lo: number; hi: number }
  | { k: "word"; neg: boolean }
  | { k: "digit"; neg: boolean }
  | { k: "space"; neg: boolean };

type Ast =
  | { t: "empty" }
  | { t: "atom"; atom: Atom }
  | { t: "cat"; xs: Ast[] }
  | { t: "alt"; xs: Ast[] }
  | { t: "rep"; x: Ast; min: number; max: number | null; lazy: boolean };

type Op =
  | { op: "char"; ch: string; next: number }
  | { op: "dot"; next: number }
  | { op: "any"; next: number }
  | { op: "class"; neg: boolean; items: ClassItem[]; next: number }
  | { op: "anchor"; kind: "start" | "end" | "bound" | "notbound"; next: number }
  | { op: "split"; a: number; b: number }
  | { op: "jump"; to: number }
  | { op: "save"; next: number }
  | { op: "match" };

interface Prog {
  ops: Op[];
  flags: Flags;
  /** First instruction of the pattern. Alternation's split is not always at 0. */
  entry: number;
  /** Lazy `.*?` loop used by an unanchored test. */
  search: number;
}

const WORD = /[A-Za-z0-9_]/;
const SPACE = new Set([" ", "\t", "\n", "\r", "\f"]);

function isWord(ch: string): boolean {
  return WORD.test(ch);
}

function isSpace(ch: string): boolean {
  return SPACE.has(ch);
}

/** Compile `source` with usable flags (`g` `y` `d` already removed). Null: the pattern is not in the supported subset. */
export function compileBounded(source: string, flags: string): BoundedRegex | null {
  if (!source) return null;
  const parsed = parse(source, { i: flags.includes("i"), m: flags.includes("m"), s: flags.includes("s") });
  if (!parsed) return null;
  const prog = emit(parsed.ast, parsed.flags);
  if (!prog) return null;
  return {
    test(hay: string) {
      const found = run(prog, hay, 0, false);
      // A recorded match is real. `end < 0` is the budget giving up before any match.
      return !!found && found.end >= found.start;
    },
    spans(hay: string) {
      const out: RegexSpan[] = [];
      let from = 0;
      let steps = 0;
      while (from <= hay.length) {
        const found = run(prog, hay, from, true, steps);
        // A miss at this index is not the end of the haystack. Only a budget
        // stop, or a sentinel with no real match, ends the scan.
        if (!found) {
          from += 1;
          continue;
        }
        steps = found.steps;
        if (found.budget || found.end < found.start) break;
        if (found.end > found.start) {
          out.push({ from: found.start, to: found.end });
          from = found.end;
        } else {
          from += 1;
        }
      }
      return out;
    },
  };
}

function parse(source: string, flags: Flags): { ast: Ast; flags: Flags } | null {
  let i = 0;
  const peek = () => source[i] ?? "";
  const alt = (): Ast | null => {
    const xs: Ast[] = [];
    const first = concat();
    if (!first) return null;
    xs.push(first);
    while (peek() === "|") {
      i++;
      const next = concat();
      if (!next) return null;
      xs.push(next);
    }
    return xs.length === 1 ? xs[0] : { t: "alt", xs };
  };
  const concat = (): Ast | null => {
    const xs: Ast[] = [];
    while (i < source.length && peek() !== "|" && peek() !== ")") {
      const one = repeat();
      if (!one) return null;
      xs.push(one);
    }
    if (!xs.length) return { t: "empty" };
    return xs.length === 1 ? xs[0] : { t: "cat", xs };
  };
  const repeat = (): Ast | null => {
    const atom = primary();
    if (!atom) return null;
    if (i >= source.length) return atom;
    const q = quantifier();
    if (!q) return peek() === "*" || peek() === "+" || peek() === "?" || peek() === "{" ? null : atom;
    if (atom.t === "empty" || (atom.t === "atom" && atom.atom.k === "anchor")) {
      if (q.min === 1 && q.max === 1) return atom;
    }
    return { t: "rep", x: atom, min: q.min, max: q.max, lazy: q.lazy };
  };
  const quantifier = (): { min: number; max: number | null; lazy: boolean } | null => {
    const c = peek();
    if (c !== "*" && c !== "+" && c !== "?" && c !== "{") return { min: 1, max: 1, lazy: false };
    if (c === "{") {
      const saved = i;
      const braced = brace();
      if (!braced) {
        i = saved;
        return { min: 1, max: 1, lazy: false };
      }
      return braced;
    }
    i++;
    const lazy = peek() === "?";
    if (lazy) i++;
    if (c === "*") return { min: 0, max: null, lazy };
    if (c === "+") return { min: 1, max: null, lazy };
    return { min: 0, max: 1, lazy };
  };
  const brace = (): { min: number; max: number | null; lazy: boolean } | null => {
    if (peek() !== "{") return null;
    const start = i;
    i++;
    const num = () => {
      const from = i;
      while (i < source.length && source[i] >= "0" && source[i] <= "9") i++;
      if (i === from) return null;
      const n = Number(source.slice(from, i));
      return n > 1000 ? null : n;
    };
    const min = num();
    if (min === null) {
      i = start;
      return null;
    }
    let max: number | null = min;
    if (peek() === ",") {
      i++;
      if (peek() === "}") max = null;
      else {
        const read = num();
        if (read === null || read < min) return null;
        max = read;
      }
    }
    if (peek() !== "}") {
      i = start;
      return null;
    }
    i++;
    const lazy = peek() === "?";
    if (lazy) i++;
    return { min, max, lazy };
  };
  const primary = (): Ast | null => {
    if (i >= source.length) return null;
    const c = source[i];
    if (c === ")" || c === "|" || c === "*" || c === "+" || c === "?") return null;
    if (c === "(") {
      i++;
      if (peek() === "?") {
        i++;
        if (peek() !== ":") return null;
        i++;
      }
      const inner = alt();
      if (!inner || peek() !== ")") return null;
      i++;
      return inner;
    }
    if (c === "[") {
      const cls = charClass();
      return cls ? { t: "atom", atom: cls } : null;
    }
    if (c === "^") {
      i++;
      return { t: "atom", atom: { k: "anchor", kind: "start" } };
    }
    if (c === "$") {
      i++;
      return { t: "atom", atom: { k: "anchor", kind: "end" } };
    }
    if (c === ".") {
      i++;
      return { t: "atom", atom: { k: "dot" } };
    }
    if (c === "\\") {
      const atom = escapeAtom(false) as Atom | null;
      return atom ? { t: "atom", atom } : null;
    }
    i++;
    return { t: "atom", atom: { k: "char", ch: c } };
  };
  const charClass = (): Atom | null => {
    if (peek() !== "[") return null;
    i++;
    let neg = false;
    if (peek() === "^") {
      neg = true;
      i++;
    }
    const items: ClassItem[] = [];
    let closed = false;
    while (i < source.length) {
      // A `]` right after `[` or `[^` is a literal bracket, as in JavaScript.
      if (peek() === "]" && items.length > 0) {
        i++;
        closed = true;
        break;
      }
      const item = classItem();
      if (!item) return null;
      items.push(item);
    }
    if (!closed || !items.length) return null;
    return { k: "class", neg, items };
  };
  const classItem = (): ClassItem | null => {
    const start = classChar();
    if (!start) return null;
    if (typeof start !== "string") return start;
    if (peek() === "-" && source[i + 1] && source[i + 1] !== "]") {
      i++;
      const end = classChar();
      if (!end || typeof end !== "string") return null;
      const lo = start.codePointAt(0)!;
      const hi = end.codePointAt(0)!;
      if (hi < lo) return null;
      return { k: "range", lo, hi };
    }
    const code = start.codePointAt(0)!;
    return { k: "range", lo: code, hi: code };
  };
  const classChar = (): string | ClassItem | null => {
    if (i >= source.length) return null;
    if (peek() === "\\") return escapeAtom(true) as string | ClassItem | null;
    const ch = source[i];
    i++;
    return ch;
  };
  // Inside a class, a plain escaped character comes back as that character (a string).
  const escapeAtom = (inClass: boolean): Atom | ClassItem | string | null => {
    if (peek() !== "\\") return null;
    i++;
    if (i >= source.length) return null;
    const n = source[i];
    i++;
    const asItem = (item: ClassItem): Atom | ClassItem => (inClass ? item : { k: "class", neg: false, items: [item] });
    if (n === "w") return asItem({ k: "word", neg: false });
    if (n === "W") return asItem({ k: "word", neg: true });
    if (n === "d") return asItem({ k: "digit", neg: false });
    if (n === "D") return asItem({ k: "digit", neg: true });
    if (n === "s") return asItem({ k: "space", neg: false });
    if (n === "S") return asItem({ k: "space", neg: true });
    if (!inClass && n === "b") return { k: "anchor", kind: "bound" };
    if (!inClass && n === "B") return { k: "anchor", kind: "notbound" };
    if (n === "n") return inClass ? "\n" : { k: "char", ch: "\n" };
    if (n === "t") return inClass ? "\t" : { k: "char", ch: "\t" };
    if (n === "r") return inClass ? "\r" : { k: "char", ch: "\r" };
    if (n === "f") return inClass ? "\f" : { k: "char", ch: "\f" };
    if (n === "v") return inClass ? "\v" : { k: "char", ch: "\v" };
    if (n === "0") return inClass ? "\0" : { k: "char", ch: "\0" };
    if (/[1-9]/.test(n)) return null;
    return inClass ? n : { k: "char", ch: n };
  };
  const ast = alt();
  if (!ast || i !== source.length) return null;
  return { ast, flags };
}

interface Frag {
  start: number;
  outs: Array<{ at: number; slot: "next" | "a" | "b" }>;
}

function emit(ast: Ast, flags: Flags): Prog | null {
  const ops: Op[] = [];
  const frag = compile(ast, ops, flags);
  if (!frag) return null;
  const matchAt = ops.length;
  ops.push({ op: "match" });
  patch(ops, frag.outs, matchAt);
  // Prefer the pattern, then consume one code unit and try again. This is the
  // unanchored search. `spans` does not use it; it anchors at each index.
  const search = ops.length;
  const anyAt = search + 1;
  const jmp = search + 2;
  ops.push({ op: "split", a: frag.start, b: anyAt });
  ops.push({ op: "any", next: jmp });
  ops.push({ op: "jump", to: search });
  return { ops, flags, entry: frag.start, search };
}

function compile(ast: Ast, ops: Op[], flags: Flags): Frag | null {
  switch (ast.t) {
    case "empty": {
      const at = ops.length;
      ops.push({ op: "jump", to: -1 });
      return { start: at, outs: [{ at, slot: "next" }] };
    }
    case "atom":
      return compileAtom(ast.atom, ops, flags);
    case "cat": {
      let first: Frag | null = null;
      let prev: Frag | null = null;
      for (const part of ast.xs) {
        const next = compile(part, ops, flags);
        if (!next) return null;
        if (!first) first = next;
        if (prev) patch(ops, prev.outs, next.start);
        prev = next;
      }
      return first && prev ? { start: first.start, outs: prev.outs } : null;
    }
    case "alt": {
      const alts: Frag[] = [];
      for (const part of ast.xs) {
        const next = compile(part, ops, flags);
        if (!next) return null;
        alts.push(next);
      }
      // Splits are emitted in front by jumping: build a chain of splits that
      // point at alternatives already compiled. Higher priority is the first alt,
      // so the split list names it first.
      let acc = alts[alts.length - 1];
      for (let n = alts.length - 2; n >= 0; n--) {
        const at = ops.length;
        ops.push({ op: "split", a: alts[n].start, b: acc.start });
        acc = { start: at, outs: [...alts[n].outs, ...acc.outs] };
      }
      return acc;
    }
    case "rep":
      return compileRep(ast, ops, flags);
    default:
      return null;
  }
}

function compileRep(ast: Extract<Ast, { t: "rep" }>, ops: Op[], flags: Flags): Frag | null {
  const copies: Frag[] = [];
  const min = ast.min;
  for (let n = 0; n < min; n++) {
    const one = compile(ast.x, ops, flags);
    if (!one) return null;
    if (copies.length) patch(ops, copies[copies.length - 1].outs, one.start);
    copies.push(one);
  }
  if (ast.max === min) {
    if (!copies.length) {
      const at = ops.length;
      ops.push({ op: "jump", to: -1 });
      return { start: at, outs: [{ at, slot: "next" }] };
    }
    return { start: copies[0].start, outs: copies[copies.length - 1].outs };
  }
  const restMax = ast.max === null ? null : ast.max - min;
  const tail = star(ast.x, restMax, ast.lazy, ops, flags);
  if (!tail) return null;
  if (!copies.length) return tail;
  patch(ops, copies[copies.length - 1].outs, tail.start);
  return { start: copies[0].start, outs: tail.outs };
}

/** `x{0,max}` with max null meaning unbounded. Prefer the body when not lazy. */
function star(x: Ast, max: number | null, lazy: boolean, ops: Op[], flags: Flags): Frag | null {
  if (max === 0) {
    const at = ops.length;
    ops.push({ op: "jump", to: -1 });
    return { start: at, outs: [{ at, slot: "next" }] };
  }
  if (max === 1) {
    const split = ops.length;
    ops.push({ op: "split", a: -1, b: -1 });
    const body = compile(x, ops, flags);
    if (!body) return null;
    if (!lazy) {
      ops[split] = { op: "split", a: body.start, b: -1 };
      return { start: split, outs: [...body.outs, { at: split, slot: "b" }] };
    }
    ops[split] = { op: "split", a: -1, b: body.start };
    return { start: split, outs: [...body.outs, { at: split, slot: "a" }] };
  }
  if (max !== null && max > 0) {
    // Optional chain: (x (x ...)?)? so a bounded count stays a small unrolled program.
    let inner = star(x, 1, lazy, ops, flags);
    if (!inner) return null;
    for (let n = 1; n < max; n++) {
      const body = compile(x, ops, flags);
      if (!body) return null;
      patch(ops, body.outs, inner.start);
      const at = ops.length;
      if (!lazy) ops.push({ op: "split", a: body.start, b: -1 });
      else ops.push({ op: "split", a: -1, b: body.start });
      inner = { start: at, outs: lazy ? [{ at, slot: "a" }, ...inner.outs] : [{ at, slot: "b" }, ...inner.outs] };
    }
    return inner;
  }
  const split = ops.length;
  ops.push({ op: "split", a: -1, b: -1 });
  const body = compile(x, ops, flags);
  if (!body) return null;
  const jmp = ops.length;
  ops.push({ op: "jump", to: split });
  patch(ops, body.outs, jmp);
  if (!lazy) {
    ops[split] = { op: "split", a: body.start, b: -1 };
    return { start: split, outs: [{ at: split, slot: "b" }] };
  }
  ops[split] = { op: "split", a: -1, b: body.start };
  return { start: split, outs: [{ at: split, slot: "a" }] };
}

function compileAtom(atom: Atom, ops: Op[], flags: Flags): Frag {
  const at = ops.length;
  if (atom.k === "char") ops.push({ op: "char", ch: foldChar(atom.ch, flags.i), next: -1 });
  else if (atom.k === "dot") ops.push({ op: "dot", next: -1 });
  else if (atom.k === "any") ops.push({ op: "any", next: -1 });
  else if (atom.k === "class") ops.push({ op: "class", neg: atom.neg, items: widen(atom.items, flags.i), next: -1 });
  else ops.push({ op: "anchor", kind: atom.kind, next: -1 });
  return { start: at, outs: [{ at, slot: "next" }] };
}

function widen(items: ClassItem[], insensitive: boolean): ClassItem[] {
  if (!insensitive) return items;
  const out = [...items];
  for (const item of items) {
    if (item.k !== "range") continue;
    const lo = String.fromCodePoint(item.lo);
    const hi = String.fromCodePoint(item.hi);
    if (lo >= "A" && hi <= "Z") out.push({ k: "range", lo: item.lo + 32, hi: item.hi + 32 });
    else if (lo >= "a" && hi <= "z") out.push({ k: "range", lo: item.lo - 32, hi: item.hi - 32 });
  }
  return out;
}

function patch(ops: Op[], outs: Frag["outs"], target: number) {
  for (const out of outs) {
    const op = ops[out.at];
    if (op.op === "split") {
      if (out.slot === "a") op.a = target;
      else op.b = target;
    } else if (op.op === "jump") op.to = target;
    else if (op.op === "save" || op.op === "char" || op.op === "dot" || op.op === "any" || op.op === "class" || op.op === "anchor") op.next = target;
  }
}

interface Thread {
  pc: number;
  start: number;
}

interface Run {
  start: number;
  end: number;
  steps: number;
  budget: boolean;
}

function run(prog: Prog, hay: string, from: number, anchored: boolean, stepsIn = 0): Run | null {
  const ops = prog.ops;
  const entry = anchored ? prog.entry : prog.search;
  const seen = new Int32Array(ops.length);
  let gen = 1;
  let steps = stepsIn;
  let clist: Thread[] = [];
  let nlist: Thread[] = [];
  const add = (list: Thread[], pc: number, start: number, sp: number) => {
    if (pc < 0 || pc >= ops.length || seen[pc] === gen) return;
    const op = ops[pc];
    if (op.op === "jump") {
      seen[pc] = gen;
      add(list, op.to, start, sp);
      return;
    }
    if (op.op === "split") {
      seen[pc] = gen;
      add(list, op.a, start, sp);
      add(list, op.b, start, sp);
      return;
    }
    if (op.op === "save") {
      seen[pc] = gen;
      add(list, op.next, sp, sp);
      return;
    }
    if (op.op === "anchor") {
      if (!anchor(op.kind, hay, sp, prog.flags.m)) return;
      seen[pc] = gen;
      add(list, op.next, start, sp);
      return;
    }
    seen[pc] = gen;
    list.push({ pc, start });
  };
  add(clist, entry, from, from);
  let best: { start: number; end: number } | null = null;
  for (let sp = from; sp <= hay.length; sp++) {
    gen++;
    if (gen === 0x7fffffff) {
      seen.fill(0);
      gen = 1;
    }
    let matched = false;
    for (let ti = 0; ti < clist.length; ti++) {
      steps++;
      if (steps > STEP_BUDGET) return best ? { ...best, steps, budget: true } : { start: from, end: -1, steps, budget: true };
      const thread = clist[ti];
      const op = ops[thread.pc];
      if (op.op === "match") {
        best = { start: thread.start, end: sp };
        matched = true;
        break;
      }
      if (sp >= hay.length) continue;
      const ch = hay[sp];
      if (accepts(op, ch, prog.flags)) add(nlist, "next" in op ? op.next : -1, thread.start, sp + 1);
    }
    const swap = clist;
    clist = nlist;
    nlist = swap;
    nlist.length = 0;
    if (!clist.length) break;
    if (matched && !clist.length) break;
  }
  return best ? { ...best, steps, budget: false } : null;
}

function accepts(op: Op, ch: string, flags: Flags): boolean {
  if (op.op === "any") return true;
  if (op.op === "dot") return flags.s || ch !== "\n";
  if (op.op === "char") return foldChar(ch, flags.i) === op.ch;
  if (op.op === "class") return classHit(op, ch) !== op.neg;
  return false;
}

function classHit(op: Extract<Op, { op: "class" }>, ch: string): boolean {
  const code = ch.codePointAt(0)!;
  for (const item of op.items) {
    if (item.k === "range") {
      if (code >= item.lo && code <= item.hi) return true;
    } else if (item.k === "word") {
      if (isWord(ch) !== item.neg) return true;
    } else if (item.k === "digit") {
      if (digit(ch) !== item.neg) return true;
    } else if (isSpace(ch) !== item.neg) return true;
  }
  return false;
}

function digit(ch: string): boolean {
  return ch >= "0" && ch <= "9";
}

function foldChar(ch: string, insensitive: boolean): string {
  if (!insensitive) return ch;
  const lower = ch.toLowerCase();
  return lower.length === 1 ? lower : ch;
}

function anchor(kind: "start" | "end" | "bound" | "notbound", hay: string, sp: number, multi: boolean): boolean {
  if (kind === "start") return sp === 0 || (multi && hay[sp - 1] === "\n");
  if (kind === "end") return sp === hay.length || (multi && hay[sp] === "\n");
  const left = sp > 0 && isWord(hay[sp - 1]);
  const right = sp < hay.length && isWord(hay[sp]);
  const bound = left !== right;
  return kind === "bound" ? bound : !bound;
}
