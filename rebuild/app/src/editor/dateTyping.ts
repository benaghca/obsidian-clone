/**
 * A date typed as digits. Chromium (and so Obsidian) moves a date field to its next part once a
 * part is full, so 11032026 is 11/03/2026. WebKitGTK's field doesn't: every digit rolls the part it
 * is on, and 11032026 left a clamped month on the old date. Script can't move the native field's
 * focus, so once the part being typed is full this takes the keys and fills the next parts itself,
 * in the order the field shows them, until the field is clicked or left.
 *
 * What it fills is kept apart from what the field shows: a part may be blank, and holds the number
 * typed even when it doesn't fit (a day of 39, or 29 before the year 2028). The field shows the
 * parts with blanks taken from the date it held (or today) and each part cut to fit, greyed while
 * the date isn't whole and real. Leaving it writes the date only when every part was entered, the
 * year with all four digits, and the date is real; otherwise the field goes back to the last value
 * saved, as a native field leaves an unfinished date unsaved. Seconds may be left out.
 *
 * This is the field's only writer. What is typed, by the field itself or here, is written when the
 * field is left, after the same checks, so a part typed wrong never leaves another date saved (Chromium
 * sends `change` after each part it fills). A calendar choice, a value set without a key, is written
 * at once and ends any draft.
 */
type Kind = "year" | "month" | "day" | "hour" | "minute" | "second" | "dayPeriod";
type Num = Exclude<Kind, "dayPeriod">;
/** Parts as the field shows them: hour is 1-12 on a 12-hour clock, with pm. Null is blank. */
type Parts = Record<Num, number | null> & { pm: boolean | null };

const NUMS: Num[] = ["year", "month", "day", "hour", "minute", "second"];
const FORM = /^(\d{4,})-(\d{2})-(\d{2})(?:T(\d{2}):(\d{2})(?::(\d{2}))?)?/;
const SEPARATOR = /^[/\-.:, ]$/;
const TABBABLE = 'a[href], button, input, select, textarea, [tabindex], [contenteditable="true"]';

const range = (kind: Num, h12: boolean): [number, number] =>
  kind === "year" ? [1, 9999] : kind === "month" ? [1, 12] : kind === "day" ? [1, 31] : kind === "hour" ? (h12 ? [1, 12] : [0, 23]) : [0, 59];
/** A part is full at its width, or when no further digit could fit (a month starting with 2). */
export const full = (kind: Num, digits: string, h12: boolean) => {
  const high = range(kind, h12)[1];
  return !!digits && (digits.length >= String(high).length || +digits * 10 > high);
};
const days = (year: number, month: number) => new Date(Date.UTC(year, month, 0)).getUTCDate();

/**
 * How much work working out a trail of keys may take (ways looked at, copied, merged or summed up), per
 * replay, and how many keys a trail keeps. `out`: the last replay ran past the budget; `runs`: replays so far.
 */
export const replay = { budget: 20000, keys: 600, out: false, runs: 0 };

const fieldFormat = (time: boolean, seconds: boolean, lang?: string) =>
  new Intl.DateTimeFormat(lang || undefined, {
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    ...(time ? { hour: "2-digit", minute: "2-digit", ...(seconds ? { second: "2-digit" } : {}) } : {}),
  });

/** The field's parts in the order this locale shows them, and whether its hours are 1-12. */
export function partOrder(time: boolean, seconds: boolean, lang?: string): { kinds: Kind[]; h12: boolean } {
  const format = fieldFormat(time, seconds, lang);
  const kinds = format
    .formatToParts(new Date(2026, 10, 3, 21, 45, 30))
    .map((p) => p.type)
    .filter((t): t is Kind => t === "dayPeriod" || (NUMS as string[]).includes(t));
  return { kinds, h12: !!format.resolvedOptions().hour12 };
}

/**
 * Where each part of the field's whole value is drawn, left to right on screen: the value as this locale
 * writes it (a year with four digits, as the field draws it), measured in the field's font from the left of
 * its content box, each part with the 1px either side properties.css gives it (both engines draw the parts
 * there, in that font). Null with no whole value (a blank part is drawn as the engine likes), no layout, a
 * number not two digits (a locale's own form), a value that doesn't fit in the field, a field with a lang
 * of its own, or a field drawn at another size than its CSS size (CSS zoom, the browser preview's stand-in
 * for the app's webview zoom: Chromium's clicks in a zoomed date field don't land where it draws the
 * parts): a click is then not placed.
 */
export function partSpans(input: HTMLInputElement, seconds: boolean): { type: Kind; left: number; right: number }[] | null {
  const m = FORM.exec(input.value);
  if (!m || typeof input.getBoundingClientRect !== "function" || typeof getComputedStyle !== "function") return null;
  // The field is drawn in the browser's own locale, whatever its lang says (Chromium); Intl's default is that
  // locale, so a field with a lang of its own is not measured.
  if (input.lang) return null;
  const context = document.createElement("canvas").getContext("2d");
  if (!context) return null;
  const style = getComputedStyle(input);
  context.font = `${style.fontStyle} ${style.fontWeight} ${style.fontSize} ${style.fontFamily}`;
  const time = input.type === "datetime-local";
  const date = new Date(2000, 0, 1, +(m[4] ?? 0), +(m[5] ?? 0), +(m[6] ?? 0));
  date.setFullYear(+m[1], +m[2] - 1, +m[3]);
  const box = input.getBoundingClientRect();
  const [left, padLeft, padRight, right] = [style.borderLeftWidth, style.paddingLeft, style.paddingRight, style.borderRightWidth].map((v) => parseFloat(v) || 0);
  const css = (parseFloat(style.width) || 0) + (style.boxSizing === "border-box" ? 0 : left + padLeft + padRight + right);
  if (Math.abs(box.width - css) > 0.5) return null;
  let x = box.left + left + padLeft;
  const spans: { type: Kind; left: number; right: number }[] = [];
  // Each part is drawn with 1px either side, the text between with none (properties.css).
  for (const p of fieldFormat(time, seconds).formatToParts(date)) {
    const part = p.type === "dayPeriod" || (NUMS as string[]).includes(p.type);
    const text = p.type === "year" ? p.value.padStart(4, "0") : p.value;
    if (part && p.type !== "dayPeriod" && text.length !== (p.type === "year" ? 4 : 2)) return null;
    const width = context.measureText(text).width;
    if (part) {
      spans.push({ type: p.type as Kind, left: x + 1, right: x + 1 + width });
      x += width + 2;
    } else x += width;
  }
  // Nor when the value measured doesn't fit in the field (its font or layout isn't the one measured).
  return x <= box.right - padRight - right ? spans : null;
}

function read(value: string, h12: boolean): Parts | null {
  const m = FORM.exec(value);
  if (!m) return null;
  const hour = +(m[4] ?? 0);
  return { year: +m[1], month: +m[2], day: +m[3], hour: h12 ? hour % 12 || 12 : hour, minute: +(m[5] ?? 0), second: +(m[6] ?? 0), pm: hour >= 12 };
}

/** The value for `p`, its blanks taken from `fill` and each part cut to fit (a no-op for a whole, real date). */
function write(p: Parts, fill: Parts, time: boolean, h12: boolean): string {
  const [year, month, day, hour, minute, second] = NUMS.map((k) => {
    const [low, high] = range(k, h12);
    return Math.min(Math.max(p[k] ?? fill[k] ?? 0, low), high);
  });
  const pad = (n: number, w = 2) => String(n).padStart(w, "0");
  const date = `${pad(year, 4)}-${pad(month)}-${pad(Math.min(day, days(year, month)))}`;
  if (!time) return date;
  const h = h12 ? (hour % 12) + ((p.pm ?? fill.pm) ? 12 : 0) : hour;
  return `${date}T${pad(h)}:${pad(minute)}${second ? `:${pad(second)}` : ""}`;
}

/** Focus the control before or after `from` in tab order, as Tab past a field's first or last part does. */
function tabAway(from: HTMLElement, back: boolean) {
  const all = [...document.querySelectorAll<HTMLElement>(TABBABLE)].filter((e) => e.tabIndex >= 0 && !e.matches(":disabled") && e.getClientRects().length);
  const to = all[all.indexOf(from) + (back ? -1 : 1)];
  if (to) to.focus();
  else from.blur();
}

/**
 * Follow typing in a date or datetime-local `input`; `commit` writes its value (and nothing else does).
 * Returns what cancels the edit: the field shows the value last committed (or, with none, the one it was
 * made with) and leaving it then writes nothing (S1208 RY integration review int7).
 */
export function typeDates(input: HTMLInputElement, commit: () => void, now = () => new Date()): () => void {
  const time = input.type === "datetime-local";
  let order: ReturnType<typeof partOrder> | null = null;
  // parts: what this fills (null while the field moves itself); at: the part it is on; typed: the
  // digits typed into the current part; kind: the part the field itself is on, once known (learned from a
  // digit, a click well inside a part of a whole value, or the part it changed when a draft is handed to
  // it; kept by Backspace, Delete, a step, a letter or Escape, moved by Left, Right and Tab, lost on any
  // other click or key, or a digit after a full part while the field has no value).
  let parts: Parts | null = null;
  let at = 0;
  let typed = "";
  let kind: Num | null = null;
  // While `kind` isn't known, the parts the field may be on, when that is narrowed down: those either side
  // of a click not well inside one (at a part's edge, or between two), or AM/PM after a click well inside
  // it; moved by Left, Right and Tab (from `kind` too: Right onto AM/PM), kept as `kind` would be. A digit
  // that changes nothing is credited to the one part showing it only if the field may be on that part and
  // not on AM/PM, which takes no digit; with nothing narrowed down, only if the field has no AM/PM.
  let near: Kind[] | null = null;
  // The digits of the part this just moved on from by itself (a 6 fills the seconds).
  let moved = "";
  // A digit the field is taking: the value before it, until its input event (or the next key) says where it went.
  let before = "";
  // The key that typed it (its code): at that key's keyup, with no input event before it, it changed nothing.
  let beforeKey = "";
  // The value last saved: put back when a date is left unfinished.
  let saved = input.value;
  // What the field held when this took over: shown in blank parts.
  let start = "";
  // Whether the field has held a whole date: one whose part was just cleared (Backspace) is typed natively again.
  let held = !!input.value;
  // Parts the field took digits for that don't fit (13 as a month, which WebKitGTK shows as 12) or a year
  // of fewer than four digits, or a draft's parts left wrong when the field took it over: such a value
  // isn't written. Cleared by leaving, or a calendar choice.
  const bad = new Set<Kind>();
  // The keys down that the field may take as a change (a digit, a letter for AM/PM, Backspace, Up...),
  // each by its code, once: an input event while any is down is typing. Left, Right and Tab too: leaving a
  // part with a digit pending sets it (Chromium makes a lone 0 in the day 01; review r19). Only a key's own
  // keyup ends its mark (another key's input or keyup doesn't); so do a click, leaving, and a key that may
  // open the calendar. Other keys (Shift, F2) leave the marks alone. Any other input event (no such key:
  // the calendar takes the keys while it is open) is a choice.
  const marks = new Set<string>();
  const keyOf = (e: KeyboardEvent) => e.code || e.key;
  const edits = (e: KeyboardEvent) =>
    (e.key.length === 1 && e.key !== " ") || /^(Backspace|Delete|ArrowUp|ArrowDown|ArrowLeft|ArrowRight|Tab|PageUp|PageDown|Home|End)$/.test(e.key);
  // The seconds were set in this edit (typed, stepped or cleared): typing the minutes keeps them.
  let secondsSet = false;

  const fits = (k: Num, n: number) => n >= range(k, order!.h12)[0] && n <= range(k, order!.h12)[1];
  // Parts typed in the draft: their digits, so a year of two digits is known to be unfinished.
  const digitsOf: Partial<Record<Num, string>> = {};
  const whole = (p: Parts) =>
    order!.kinds.every((k) =>
      k === "dayPeriod" ? p.pm !== null : k === "second" ? p.second === null || fits(k, p.second) : p[k] !== null && fits(k, p[k]!) && (k !== "year" || (digitsOf.year ?? "0000").length >= 4),
    ) && p.day! <= days(p.year!, p.month!);
  const done = (p: Parts) => whole(p) && !bad.size;
  // A part that keeps the draft from being written (seconds may be blank, not wrong; a day past its
  // month's end is wrong, whatever else is; one already wrong stays so, AM/PM too).
  const off = (p: Parts, k: Kind) =>
    bad.has(k) ||
    (k === "dayPeriod"
      ? p.pm === null
      :
        (p[k] === null
          ? k !== "second"
          : !fits(k, p[k]!) || (k === "year" && (digitsOf.year ?? "0000").length < 4) || (k === "day" && p.year !== null && p.month !== null && fits("month", p.month) && p.day! > days(p.year, p.month))));
  // The first such part.
  const wrong = (p: Parts) => order!.kinds.findIndex((k) => off(p, k));
  // The last whole value the field held, as shown by the draft or seen in an input event: kept while a part
  // is cleared (no value), so the part set again is told by what changed across the gap.
  let seen = input.value;
  const show = () => {
    const { h12 } = order!;
    const d = now();
    const today: Parts = { year: d.getFullYear(), month: d.getMonth() + 1, day: d.getDate(), hour: h12 ? d.getHours() % 12 || 12 : d.getHours(), minute: d.getMinutes(), second: 0, pm: d.getHours() >= 12 };
    input.value = seen = write(parts!, read(start, h12) ?? today, time, h12);
    input.classList.toggle("is-partial", !done(parts!));
  };
  const reset = () => {
    parts = null;
    typed = "";
    moved = "";
    kind = null;
    near = null;
    before = "";
    for (const k in digitsOf) delete digitsOf[k as Num];
    secondsSet = false;
    trail = null;
    // Greyed while a part keeps the date from being written (left so by a draft handed over, or 13 typed).
    input.classList.toggle("is-partial", bad.size > 0);
  };
  const save = () => {
    if (!input.validity.valid || input.value === saved) return;
    commit();
    saved = input.value;
  };
  // Leaving: a whole, real date is written, typed here or by the field itself; anything else goes back
  // to the value saved before the typing began.
  const finish = () => {
    // A digit the field took that sent no input event (it changed nothing) is placed first.
    if (!parts && before) learn(before);
    before = "";
    // The field's own unfinished date (a part cleared with Backspace and left blank) has no value and is
    // bad input; every part cleared is an empty value, a cleared property.
    if (parts ? !done(parts) : bad.size || (!input.value && input.validity.badInput)) input.value = seen = saved;
    else {
      if (parts) held = true;
      save();
    }
    bad.clear();
    reset();
    marks.clear();
  };
  const cancel = () => {
    input.value = seen = saved;
    picked = false;
    bad.clear();
    reset();
    marks.clear();
  };
  // The field changed the draft itself, with a key the draft leaves to it (Page Up, Home...): it takes the
  // keys again, as after a click. The part it changed is its own now; any other part the draft had blank
  // or wrong stays wrong, so leaving goes back to the value saved before unless that part is typed again.
  // A value the field can't hold (a part cleared) changed no part that counts.
  const changed = (was: string) => {
    const { kinds, h12 } = order!;
    const a = read(was, h12);
    const b = read(input.value, h12);
    return kinds.filter((k) => a && b && (k === "dayPeriod" ? a.pm !== b.pm : a[k] !== b[k]));
  };
  const handOff = (was: string) => {
    const p = parts!;
    const mine = changed(was);
    const left = order!.kinds.filter((k) => off(p, k));
    held = true;
    bad.clear();
    for (const k of left) if (!mine.includes(k)) bad.add(k);
    reset();
    // The field is on the part it changed.
    if (mine.length === 1 && mine[0] !== "dayPeriod") kind = mine[0];
  };
  // Keys pressed while the part the field is on isn't known (after a click, or a key it can't follow), with
  // no draft: `from` is the last whole value then, `bad` the parts wrong then, `blank` whether the field has
  // had no value since (a part cleared). Ended when the part is known again.
  let trail: { from: string; bad: Set<Kind>; keys: string[]; blank: boolean; left?: number } | null = null;
  // The field has a value again after having none: the keys are played over `from` as the field would take
  // them, from each part it might have been on, moving on after a full part (Chromium) or not (WebKitGTK).
  // A way that shows the value the field shows is one the keys may have gone; in it a part typed is right
  // if what was typed fits (a year with four digits; 13 shown as 12, or a lone 0 shown as 01, doesn't), a
  // part stepped is right, a part not reached keeps what it had. A part is wrong if it is wrong in any way,
  // right if right in every way; one that some way leaves as it was stays as it was (wrong, if it was). With
  // no way at all, every part is wrong. A click while the field had no value is one more key: from it the
  // field may be on any part. A step may have been ignored (WebKitGTK and Page Up): both are tried. The
  // part the field is on is known again when every way ends on the same one.
  const settle = () => {
    const { kinds, h12 } = order!;
    const t = trail!;
    replay.runs++;
    // Past the keys a trail keeps, which way they went isn't worked out: every part is wrong (leaving goes
    // back), and the keys after start a trail of their own. (The four digits after a replay past the budget
    // don't count against it.)
    if (t.left === undefined && t.keys.length > replay.keys) {
      for (const k of kinds) bad.add(k);
      trail = null;
      return;
    }
    const a = read(t.from, h12);
    const b = read(input.value, h12)!;
    const last = kinds.length - 1;
    // What a part's value comes to in the value shown: "k" not reached and wrong before (it stays so), "x"
    // not shown (blank, or another number), "w" shown but wrong (13 shown as 12, a short year), "r" right
    // (or not reached and as it was, right before). A later key sets a part without regard to what it
    // held, so ways that differ only in what their parts held, but come to the same, end the same.
    const outcome = (k: Kind, v: string) => {
      if (v === "") return "x";
      if (v === "step") return "r";
      if (k === "dayPeriod") return (v === "p") === b.pm ? "r" : "x";
      const [low, high] = range(k, h12);
      const width = String(high).length;
      if (Math.min(Math.max(+v.slice(-width), low), high) !== b[k]) return "x";
      return !fits(k, +v) || v.length > width || (k === "year" && v.length < 4) ? "w" : "r";
    };
    const kept = kinds.map((k) => (!a || (k === "dayPeriod" ? a.pm !== b.pm : a[k] !== b[k]) ? "x" : t.bad.has(k) ? "k" : "r")).join("");
    // Where the field may be after a key (the part, the digits typed into it), from where it was, and what the
    // key set the part it was on to (null: nothing).
    type Head = { at: number; cur: string; advance: boolean };
    const moves = (head: Head, key: string): [Head, string | null][] => {
      const k = kinds[head.at];
      const to = (at: number, cur = ""): [Head, null] => [{ ...head, at, cur }, null];
      const setTo = (v: string, cur = "", at = head.at): [Head, string] => [{ ...head, at, cur }, outcome(k, v)];
      const by = key === "ArrowRight" || key === "Tab" || (SEPARATOR.test(key) && head.cur) ? 1 : key === "ArrowLeft" || key === "BackTab" ? -1 : 0;
      // A click while the field had no value: the part it is on is any of them.
      if (key === "click") return kinds.map((_, at) => to(at));
      if (/^\d$/.test(key)) {
        if (k === "dayPeriod") return [to(head.at, head.cur)];
        const cur = head.cur + key;
        return [head.advance && full(k, cur, h12) && head.at < last ? setTo(cur, "", head.at + 1) : setTo(cur, cur)];
      }
      if (by) return [to(Math.min(Math.max(head.at + by, 0), last))];
      if (key === "Backspace" || key === "Delete") return [setTo("")];
      // A step sets its part, or the field ignored it (WebKitGTK and Page Up): both are tried.
      if (/^(ArrowUp|ArrowDown|PageUp|PageDown|Home|End)$/.test(key)) return [setTo("step"), to(head.at)];
      if (/^[ap]$/i.test(key) && k === "dayPeriod") return [setTo(key.toLowerCase())];
      return [to(head.at)];
    };
    const id = (head: Head) => `${+head.advance}${head.at} ${head.cur}`;
    const starts = [false, true].flatMap((advance) => kinds.map((_, at) => ({ at, cur: "", advance })));
    // Every way, each as what its parts come to, by where the field is after it. A key that sets no part
    // shares the ways it had; a click shares one set (every way so far, per engine) for every part. The
    // work is bounded: every way looked at, copied or merged counts, and past the budget the ways aren't
    // known.
    let budget = replay.budget;
    type Group = { head: Head; ways: Set<string>; own?: boolean };
    let groups: Group[] | null = starts.map((head) => ({ head, ways: new Set([kept]) }));
    for (const key of t.keys) {
      if (!groups) break;
      const next = new Map<string, Group>();
      const add = (head: Head, ways: Set<string>) => {
        const got = next.get(id(head));
        if (!got) return void next.set(id(head), { head, ways });
        if (got.ways === ways) return;
        // Charged before it is done; what the balance can't pay for isn't done.
        budget -= (got.own ? 0 : got.ways.size) + ways.size;
        if (budget < 0) return;
        if (!got.own) {
          got.ways = new Set(got.ways);
          got.own = true;
        }
        for (const w of ways) got.ways.add(w);
      };
      if (key === "click")
        for (const advance of [false, true]) {
          const all = new Set<string>();
          for (const g of groups) {
            if (g.head.advance !== advance) continue;
            budget -= g.ways.size;
            if (budget < 0) break;
            for (const w of g.ways) all.add(w);
          }
          if (budget < 0) break;
          if (all.size) for (let at = 0; at <= last; at++) add({ at, cur: "", advance }, all);
        }
      else
        for (const { head, ways } of groups) {
          if (--budget < 0) break;
          for (const [to, set] of moves(head, key)) {
            if (set) budget -= ways.size;
            if (budget < 0) break;
            add(to, set ? new Set([...ways].map((w) => w.slice(0, head.at) + set + w.slice(head.at + 1))) : ways);
          }
        }
      groups = budget < 0 ? null : [...next.values()];
    }
    const ways: { is: Map<Kind, "right" | "wrong">; on: Kind; cur: string }[] = [];
    // Each way is charged for what is made of it below: its map, a look per part, and the part it ends on.
    for (const { head, ways: sets } of groups ?? [])
      for (const set of sets) {
        budget -= kinds.length + 2;
        if (budget < 0) break;
        if (set.includes("x")) continue;
        const is = new Map<Kind, "right" | "wrong">();
        kinds.forEach((k, n) => set[n] !== "k" && is.set(k, set[n] === "w" ? "wrong" : "right"));
        ways.push({ is, on: kinds[head.at], cur: head.cur });
      }
    bad.clear();
    for (const k of t.bad) bad.add(k);
    replay.out = budget < 0;
    if (replay.out) {
      // The ways weren't all worked out, which isn't a sign the edit is wrong. Then, for each part and each
      // thing it may come to, only what the other parts may come to alongside (one bit each for k, x, w, r):
      // more ways than the real ones, as parts beyond the pair aren't kept together, but bounded. A part's
      // outcome that leaves another part not shown in every way is in no way that ends as shown. Of the
      // rest: wrong in any, wrong; right in every, right; otherwise as it was; a part with none, no way at
      // all. With more ways than the real ones this only errs toward wrong.
      const bit: Record<string, number> = { k: 1, x: 2, w: 4, r: 8 };
      type Cond = (number[] | null)[][];
      const join = (a: Cond, b: Cond): Cond => a.map((row, p) => row.map((v, n) => (v && b[p][n] ? v.map((m, q) => m | b[p][n]![q]) : (v ?? b[p][n]))));
      const setAt = (c: Cond, at: number, to: number): Cond => {
        const out: Cond = c.map((row, p) => (p === at ? [null, null, null, null] : row.map((v) => v && v.map((m, q) => (q === at ? to : m)))));
        const any = c[at].reduce<number[] | null>((u, v) => (v ? (u ? u.map((m, q) => m | v[q]) : [...v]) : u), null);
        if (any) {
          any[at] = to;
          out[at][Math.log2(to)] = any;
        }
        return out;
      };
      const start: Cond = kinds.map((_, p) => [0, 1, 2, 3].map((n) => (bit[kept[p]] === 1 << n ? [...kept].map((c) => bit[c]) : null)));
      let conds = starts.map((head) => ({ head, c: start }));
      for (const key of t.keys) {
        const next = new Map<string, { head: Head; c: Cond }>();
        const add = (head: Head, c: Cond) => {
          const got = next.get(id(head));
          if (!got) next.set(id(head), { head, c });
          else if (got.c !== c) got.c = join(got.c, c);
        };
        if (key === "click")
          for (const advance of [false, true]) {
            const of = conds.filter((g) => g.head.advance === advance);
            if (of.length) {
              const all = of.map((g) => g.c).reduce(join);
              for (let at = 0; at <= last; at++) add({ at, cur: "", advance }, all);
            }
          }
        else for (const { head, c } of conds) for (const [to, set] of moves(head, key)) add(to, set ? setAt(c, head.at, bit[set]) : c);
        conds = [...next.values()];
      }
      const all = conds.length ? conds.map((g) => g.c).reduce(join) : null;
      const mayOf = (c: Cond | null) => kinds.map((_, p) => [bit.k, bit.w, bit.r].filter((b) => c?.[p][Math.log2(b)]?.every((m, q) => q === p || m !== bit.x)));
      const may = mayOf(all);
      if (may.some((m) => !m.length)) for (const k of kinds) bad.add(k);
      else
        kinds.forEach((k, p) => {
          if (may[p].includes(bit.w)) bad.add(k);
          else if (may[p].every((b) => b === bit.r)) bad.delete(k);
        });
      // The field is on the part every place in some way ends on, if they agree (a place with a part that
      // may come to nothing shown is in no way; review r20). If every place left agrees, the trail ends.
      // Otherwise it is played again for at most the next four digits (the most a part takes, which may yet
      // tell where these keys went: 0 then 5 in the day); any other key, or a fifth digit, starts a new trail
      // from the value shown, with the parts wrong then (none while the part is known). So a trail run past
      // the budget isn't played again for every later key.
      const live = conds.filter((g) => mayOf(g.c).every((m) => m.length));
      const head = live[0]?.head;
      const on = head && kinds[head.at];
      if (on && on !== "dayPeriod" && live.every((g) => g.head.at === head.at && g.head.cur === head.cur)) {
        kind = on;
        typed = head.cur;
        near = null;
        if (live.length === conds.length) {
          trail = null;
          return;
        }
      }
      t.left ??= 4;
      return;
    }
    if (!ways.length) for (const k of kinds) bad.add(k);
    for (const k of kinds) {
      const is = ways.map((w) => w.is.get(k));
      if (is.includes("wrong")) bad.add(k);
      else if (is.length && is.every((x) => x === "right")) bad.delete(k);
    }
    const on = ways[0]?.on;
    if (on && on !== "dayPeriod" && ways.every((w) => w.on === on && w.cur === ways[0].cur)) {
      kind = on;
      typed = ways[0].cur;
      trail = null;
      near = null;
    }
  };
  // A key the field takes while its part isn't known.
  const follow = (key: string) => {
    if (trail?.left !== undefined && (!/^\d$/.test(key) || trail.left-- <= 0)) trail = null;
    if (!trail && kind) return;
    trail ??= { from: seen, bad: new Set(bad), keys: [], blank: false };
    // One past the keys a trail keeps marks it as too long.
    if (trail.left !== undefined || trail.keys.length <= replay.keys) trail.keys.push(key);
    if (!input.value) trail.blank = true;
  };
  // Where the field put the digit typed over `was`: the part it is on, if known and that part changed (or
  // nothing did); else the one part that changed, or else the one part showing it.
  const learn = (was: string) => {
    const { h12 } = order!;
    const a = read(was, h12);
    const b = read(input.value, h12);
    if (b) held = true;
    const typedAs = (k: Num) => Math.min(Math.max(+typed, range(k, h12)[0]), range(k, h12)[1]);
    if (!b) {
      // Still no value: the digit is checked in the part the field is on, if known, and the last whole
      // value takes it, so the part that gives the field its value again is told from this one.
      const s = read(seen, h12);
      if (kind && s) {
        s[kind] = typedAs(kind);
        seen = write(s, s, time, h12);
      }
    } else if (trail?.blank) return settle();
    else if (a) {
      const changed = NUMS.filter((k) => a[k] !== b[k]);
      const shows = NUMS.filter((k) => order!.kinds.includes(k) && b[k] === typedAs(k));
      // Nothing changed: the digit is the known part's (the field moves on only from a full part that
      // isn't last, and Grove takes over before then), or else the one part showing it (a 4 on April).
      // A part set again to what it had, in a part not known, is the one part showing it, if the field may
      // be on it and not on AM/PM (`near`; reviews r19 to r21), or none.
      const one = shows.length === 1 && (near ? near.includes(shows[0]) && !near.includes("dayPeriod") : !order!.kinds.includes("dayPeriod"));
      const found = kind && (changed.includes(kind) || !changed.length) ? kind : changed.length === 1 ? changed[0] : !changed.length && one ? shows[0] : null;
      // Several parts changed (across a gap with no value), none of them known to be the one typed in:
      // which took what isn't known, so each is wrong until set again.
      if (!found) for (const k of changed) bad.add(k);
      // A new part (Chromium moved on) holds only the last digit; so does one that doesn't show all of them.
      if (found && (kind ? found !== kind : b[found] !== typedAs(found))) typed = typed.slice(-1);
      kind = found ?? kind;
      if (kind) {
        trail = null;
        near = null;
      }
    }
    if (!kind) return;
    // What was typed, not what the field made of it: 13 for a month, or a year still short of four digits.
    if (fits(kind, +typed) && (kind !== "year" || typed.length >= 4)) bad.delete(kind);
    else bad.add(kind);
  };
  // Not on focus: WebKitGTK sends focus events to the field when its value is set while focused. A
  // focus from elsewhere follows a blur, which finishes.
  input.addEventListener("blur", () => {
    focused = pressed = false;
    finish();
  });
  // Focus from a control before the field (Tab, or Enter in the property's name) lands on its first part in
  // both engines: the part the field is on is known (review r22). Not after a mousedown (the click told it),
  // nor again while focused (WebKitGTK sends focus when the value is set), nor with no control focused
  // before (the window focused again). Focus from a control after it (Shift+Tab) isn't followed.
  let focused = false;
  let pressed = false;
  input.addEventListener("mouseup", () => (pressed = false));
  input.addEventListener("focus", (e) => {
    const from = (e as FocusEvent).relatedTarget as Node | null;
    const was = focused || pressed;
    focused = true;
    if (was || parts || kind || near || typeof from?.compareDocumentPosition !== "function") return;
    if (!(from.compareDocumentPosition(input as unknown as Node) & 4)) return;
    order ??= partOrder(time, time && +input.step < 60, input.lang);
    const first = order.kinds[0];
    if (first !== "dayPeriod") kind = first;
  });
  // A value the field took with no typing on its way is a calendar choice: it ends the draft and is
  // written. Typed values, and WebKitGTK's change on leaving, wait for leaving. Events sent by script
  // are neither.
  let picked = false;
  input.addEventListener("change", (e) => {
    if (e.isTrusted === false || !picked) return;
    picked = false;
    bad.clear();
    reset();
    save();
  });
  input.addEventListener("mousedown", (e) => {
    pressed = true;
    marks.clear();
    // A click moves the native part, which this can't see. A digit the field took that sent no input
    // event is placed first, so a part it made wrong stays wrong. A draft that isn't whole goes on at its
    // first wrong part; a whole one stays in the field, unsaved, and the field takes the keys again:
    // leaving writes it (or what is typed over it), or goes back to the value saved before.
    if (!parts) {
      if (before) learn(before);
      // While the field has no value, the keys typed so far still count: the click is one more of them.
      const kept = input.value ? null : trail;
      // With a whole value, the part clicked is told by where the click is, when it is well inside one.
      order ??= partOrder(time, time && +input.step < 60, input.lang);
      const spans = kept ? null : partSpans(input, time && +input.step < 60);
      const x = e.clientX;
      const hit = spans?.find((p) => x > p.left + 2 && x < p.right - 2)?.type;
      reset();
      if (kept) {
        trail = kept;
        follow("click");
      } else if (hit && hit !== "dayPeriod") kind = hit;
      // Not well inside a part: it may be on either part beside the click.
      else if (spans && Number.isFinite(x)) near = hit ? [hit] : spans.filter((_, i) => x >= (spans[i - 1]?.right ?? -Infinity) - 2 && x <= (spans[i + 1]?.left ?? Infinity) + 2).map((p) => p.type);
      return;
    }
    const i = wrong(parts);
    if (i >= 0) {
      at = i;
      typed = "";
    } else {
      held = true;
      reset();
    }
  });
  // A key this took keeps its keyup from the field too: WebKitGTK opens the calendar on Space's keyup.
  let took = "";
  input.addEventListener("keyup", (e) => {
    // The key's own input event comes before its keyup; one after it isn't that key's.
    marks.delete(keyOf(e));
    // So a digit with no input event by its keyup changed nothing: placed now, not at the next key or on
    // leaving, so the field shows right away whether it is whole (review r22).
    if (!parts && before && keyOf(e) === beforeKey) {
      learn(before);
      before = "";
      input.classList.toggle("is-partial", bad.size > 0);
    }
    if (e.key !== took) return;
    took = "";
    e.preventDefault();
  });
  // The last key down was a letter the field may take for AM or PM.
  let letter = false;
  input.addEventListener("input", (e) => {
    if (e.isTrusted === false) return;
    const was = seen;
    if (FORM.test(input.value)) seen = input.value;
    else if (trail) trail.blank = true;
    picked = !marks.size;
    if (picked) return;
    if (parts) return handOff(was);
    if (before) {
      const typed = before;
      before = "";
      learn(typed);
    } else {
      // A step or a letter (Up, AM/PM): the field's part is whole and in range, so the part it changed
      // that was wrong (left so by a draft handed over) is right now: the part the field is on, if known,
      // or else the one part that changed. A letter that makes the field whole set AM/PM, even to what it
      // was before it was cleared. After digits typed in a part not known, they are checked first.
      const moved = changed(was);
      if (trail?.blank && FORM.test(input.value)) settle();
      else for (const k of moved) if (kind ? k === kind : moved.length === 1) bad.delete(k);
      if (letter && FORM.test(input.value)) bad.delete("dayPeriod");
    }
    // Greyed while a part keeps the date from being written (after a draft handed over, or 13 typed).
    input.classList.toggle("is-partial", bad.size > 0);
  });
  input.addEventListener("keydown", (e) => {
    // A read-only field (a Bases file timestamp) is the field's own: it takes no keys, and neither does this
    // (review r23).
    if (input.readOnly) return;
    letter = /^[ap]$/i.test(e.key);
    // What may open the calendar: Alt+Down or Up, F4, and Space unless a draft takes it as a separator
    // (WebKitGTK opens the calendar on Space's keyup, which the draft keeps from the field).
    if ((e.altKey && /^Arrow(Up|Down)$/.test(e.key)) || e.key === "F4" || (e.key === " " && !parts)) marks.clear();
    if (e.ctrlKey || e.metaKey || e.altKey || e.isComposing) return;
    // Marked whoever handles it: a key a draft doesn't take (Page Up) goes to the field.
    if (edits(e)) marks.add(keyOf(e));
    order ??= partOrder(time, time && +input.step < 60, input.lang);
    const { kinds, h12 } = order;
    const digit = /^\d$/.test(e.key);
    if (!parts) {
      // The last digit sent no input event (its part already showed it): place it now.
      if (before) {
        learn(before);
        before = "";
      }
      if (digit && !input.value && !held) {
        // Empty: nothing tells which part the field is on, so typing starts at the first part.
        parts = { year: null, month: null, day: null, hour: null, minute: null, second: null, pm: null };
        start = "";
        at = 0;
        typed = "";
      } else if (digit && kind && full(kind, typed, h12) && kinds.indexOf(kind) < kinds.length - 1 && read(input.value, h12)) {
        parts = read(input.value, h12)!;
        // The part the field took keeps what was typed into it, not what the field cut it to (13 for a month).
        if (!fits(kind, +typed)) parts[kind] = +typed;
        digitsOf[kind] = typed;
        if (kind === "second") secondsSet = true;
        bad.delete(kind);
        start = input.value;
        at = kinds.indexOf(kind) + 1;
        // The field's part moved on by itself as Grove's do: a digit where none fits (AM/PM) is still its.
        moved = typed;
        typed = "";
      } else {
        if (digit) {
          // A full part with no value to take over from (another part cleared): the field may have moved on
          // by itself (Chromium) or not (WebKitGTK), so the part it is on isn't known.
          if (kind && full(kind, typed, h12) && kinds.indexOf(kind) < kinds.length - 1) {
            kind = null;
            typed = "";
          }
          // A part cleared, the field has no value: the digit is placed against the last one it had.
          before = input.value || seen;
          beforeKey = keyOf(e);
          if (!kind || trail?.left !== undefined) follow(e.key);
          // As in the draft: the last part filled early by one digit (a 6 in 24-hour seconds) takes the
          // next digit as its own, so 69 is 69, refused, whatever the field rolls it to.
          const early = kind && full(kind, typed, h12) && typed.length < String(range(kind, h12)[1]).length && kinds.indexOf(kind) === kinds.length - 1;
          typed = kind && full(kind, typed, h12) && !early ? e.key : typed + e.key;
        } else if (e.key !== "Shift") {
          if (!kind || trail?.left !== undefined) follow(e.key === "Tab" && e.shiftKey ? "BackTab" : e.key);
          // A full part may have moved the field on by itself (Chromium): its part isn't known then.
          if (kind && full(kind, typed, h12) && kinds.indexOf(kind) < kinds.length - 1) kind = null;
          typed = "";
          // The field's part moves with Left, Right and Tab; Backspace, Delete, a step, a letter or Escape (the
          // calendar a click opened, closed) keep it.
          const by = e.key === "ArrowRight" || (e.key === "Tab" && !e.shiftKey) ? 1 : e.key === "ArrowLeft" || e.key === "Tab" ? -1 : 0;
          const from = kind ? [kind] : near;
          const to = from && [...new Set(from.map((k) => kinds[Math.min(Math.max(kinds.indexOf(k) + by, 0), kinds.length - 1)]))];
          if (by || !(letter || /^(Backspace|Delete|ArrowUp|ArrowDown|PageUp|PageDown|Escape)$/.test(e.key))) {
            kind = by && to?.length === 1 && to[0] !== "dayPeriod" ? (to[0] as Num) : null;
            near = by && to && !kind ? to : null;
          }
        }
        return;
      }
    }
    const p = parts!;
    const part = kinds[at];
    if (!digit) moved = "";
    const last = kinds.length - 1;
    if (digit && part !== "dayPeriod") {
      // A full part takes a new number, except the last part filled early by one digit (a 6 in the
      // seconds): there the digit adds to it, so seconds typed as 69 are 69, refused, not 09.
      const early = full(part, typed, h12) && typed.length < String(range(part, h12)[1]).length && at === last;
      typed = (full(part, typed, h12) && !early ? "" : typed) + e.key;
      // The number typed, kept even when it doesn't fit; blank until a leading zero has its digit.
      p[part] = +typed < range(part, h12)[0] && !full(part, typed, h12) ? null : +typed;
      digitsOf[part] = typed;
      if (part === "second") secondsSet = true;
      // Every part to the minutes typed again, and not the seconds: the time is to the minute, as
      // written without seconds. Minutes typed alone keep the seconds.
      if (!secondsSet && (["year", "month", "day", "hour", "minute"] as const).every((k) => digitsOf[k] !== undefined)) p.second = 0;
      moved = "";
      if (full(part, typed, h12) && at < last) {
        at++;
        moved = typed;
        typed = "";
      }
    } else if (digit) {
      // No digit fits AM or PM. Right after the part before moved on by itself, the digit is that part's
      // (seconds typed as 69 are 69, refused, not 06); otherwise it is dropped, never left to the field.
      const prev = kinds[at - 1];
      if (moved && prev && prev !== "dayPeriod") {
        moved += e.key;
        p[prev] = +moved;
        digitsOf[prev] = moved;
        if (prev === "second") secondsSet = true;
      }
    } else if (/^[ap]$/i.test(e.key) && kinds.includes("dayPeriod")) {
      p.pm = e.key.toLowerCase() === "p";
      bad.delete("dayPeriod");
    } else if (SEPARATOR.test(e.key)) {
      // A separator ends the part being typed; right after a part moved on by itself, it is already ended.
      if (typed && at < last) at++;
      typed = "";
    } else if (e.key === "ArrowRight" || e.key === "ArrowLeft") {
      at = Math.min(Math.max(at + (e.key === "ArrowRight" ? 1 : -1), 0), last);
      typed = "";
    } else if (e.key === "Tab") {
      typed = "";
      if (e.shiftKey ? at === 0 : at === last) {
        e.preventDefault();
        tabAway(input, e.shiftKey);
        return;
      }
      at += e.shiftKey ? -1 : 1;
    } else if (e.key === "ArrowUp" || e.key === "ArrowDown") {
      const by = e.key === "ArrowUp" ? 1 : -1;
      if (part === "dayPeriod") p.pm = !(p.pm ?? false);
      else {
        const [low, high] = range(part, h12);
        const cur = p[part] === null ? null : Math.min(Math.max(p[part]!, low), high);
        p[part] = cur === null ? (by > 0 ? low : high) : part === "year" ? Math.min(Math.max(cur + by, low), high) : ((cur - low + by + high - low + 1) % (high - low + 1)) + low;
        delete digitsOf[part];
        if (part === "second") secondsSet = true;
      }
      typed = "";
    } else if (e.key === "Backspace" || e.key === "Delete") {
      // Cleared seconds are none (zero), not the old ones; any other cleared part is blank until typed.
      if (part === "dayPeriod") p.pm = null;
      else p[part] = part === "second" ? 0 : null;
      if (part === "second") secondsSet = true;
      typed = "";
    } else return;
    if (part === "dayPeriod" ? /^(ArrowUp|ArrowDown)$/.test(e.key) : digit || /^(ArrowUp|ArrowDown|Backspace|Delete)$/.test(e.key)) bad.delete(part);
    e.preventDefault();
    took = e.key;
    show();
  });
  return cancel;
}
