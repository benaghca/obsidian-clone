/**
 * A date typed as digits. Chromium (and so Obsidian) moves a date field to its next part once a
 * part is full, so 11032026 is 11/03/2026. WebKitGTK's field doesn't: every digit rolls the part it
 * is on, and 11032026 left a clamped month on the old date. Script can't move the native field's
 * focus, so once the part being typed is full this takes the next keys and fills the next parts
 * itself, in the order the field shows them, until the field is clicked or left.
 */
type Kind = "year" | "month" | "day" | "hour" | "minute" | "second" | "dayPeriod";
type Fields = Record<Exclude<Kind, "dayPeriod">, number>;

const MAX: Record<Exclude<Kind, "dayPeriod" | "hour">, number> = { year: 9999, month: 12, day: 31, minute: 59, second: 59 };
const FORM = /^(\d{4,})-(\d{2})-(\d{2})(?:T(\d{2}):(\d{2})(?::(\d{2}))?)?/;
const SEPARATOR = /^[/\-.:, ]$/;

const max = (kind: Kind, h12: boolean) => (kind === "hour" ? (h12 ? 12 : 23) : kind === "dayPeriod" ? 1 : MAX[kind]);
/** A part is full at its width, or when no further digit could fit (a month starting with 2). */
export const full = (kind: Kind, digits: string, h12: boolean) => !!digits && (digits.length >= String(max(kind, h12)).length || +digits * 10 > max(kind, h12));

const days = (year: number, month: number) => new Date(Date.UTC(year, month, 0)).getUTCDate();

function read(value: string): Fields | null {
  const m = FORM.exec(value);
  return m && { year: +m[1], month: +m[2], day: +m[3], hour: +(m[4] ?? 0), minute: +(m[5] ?? 0), second: +(m[6] ?? 0) };
}

function write(f: Fields, time: boolean): string {
  const p = (n: number, w = 2) => String(n).padStart(w, "0");
  const date = `${p(f.year, 4)}-${p(f.month)}-${p(Math.min(f.day, days(f.year, f.month)))}`;
  return time ? `${date}T${p(f.hour)}:${p(f.minute)}${f.second ? `:${p(f.second)}` : ""}` : date;
}

/** The field's parts in the order this locale shows them, and whether its hours are 1-12. */
export function partOrder(time: boolean, seconds: boolean, lang?: string): { kinds: Kind[]; h12: boolean } {
  const format = new Intl.DateTimeFormat(lang || undefined, {
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    ...(time ? { hour: "2-digit", minute: "2-digit", ...(seconds ? { second: "2-digit" } : {}) } : {}),
  });
  const kinds = format
    .formatToParts(new Date(2026, 10, 3, 21, 45, 30))
    .map((p) => p.type)
    .filter((t): t is Kind => t === "dayPeriod" || t in MAX || t === "hour");
  return { kinds, h12: !!format.resolvedOptions().hour12 };
}

/** Follow typing in a date or datetime-local `input`; `commit` writes its value, `leave` moves focus off it. */
export function typeDates(input: HTMLInputElement, commit: () => void, leave: () => void, now = () => new Date()) {
  const time = input.type === "datetime-local";
  // at: the part this fills (null while the field moves itself); typed: the digits in the current part.
  let at: number | null = null;
  let typed = "";
  let kind: Kind | null = null;
  let before = "";
  let dirty = false;
  // Whether the field has held a whole date: one whose part was just cleared (Backspace) is typed natively again.
  let held = !!input.value;
  const reset = () => {
    at = null;
    typed = "";
    kind = null;
  };
  // Not on focus: WebKitGTK sends focus events to the field when its value is set while focused. A
  // focus from elsewhere follows a blur, which resets.
  input.addEventListener("mousedown", reset);
  input.addEventListener("blur", () => {
    reset();
    if (dirty) commit();
    dirty = false;
  });
  // A digit the field took itself: which part changed says where it is.
  input.addEventListener("input", () => {
    const was = before && read(before);
    const is = read(input.value);
    before = "";
    if (is) held = true;
    if (at !== null || !was || !is) return;
    const changed = (Object.keys(is) as (keyof Fields)[]).find((k) => is[k] !== was[k]);
    if (changed) kind = changed;
  });
  input.addEventListener("keydown", (e) => {
    if (e.ctrlKey || e.metaKey || e.altKey || e.isComposing) return;
    const { kinds, h12 } = partOrder(time, time && +input.step < 60, input.lang);
    const f = read(input.value);
    const digit = /^\d$/.test(e.key);
    if (at === null) {
      if (digit && !f && !held) {
        // Empty: nothing to read the part from, so typing starts at the first part, over today.
        const d = now();
        input.value = write({ year: d.getFullYear(), month: d.getMonth() + 1, day: d.getDate(), hour: d.getHours(), minute: d.getMinutes(), second: 0 }, time);
        at = 0;
        dirty = held = true;
      } else if (digit && kind && full(kind, typed, h12) && kinds.indexOf(kind) < kinds.length - 1) {
        at = kinds.indexOf(kind) + 1;
        typed = "";
      } else {
        if (digit) {
          before = input.value;
          typed += e.key;
        } else if (e.key !== "Shift") {
          typed = "";
          kind = null;
        }
        return;
      }
    }
    const fields = read(input.value);
    if (!fields || at === null) return;
    const part = kinds[at];
    const pm = fields.hour >= 12;
    if (digit && part !== "dayPeriod") {
      typed = (full(part, typed, h12) ? "" : typed) + e.key;
      const n = Math.min(+typed, max(part, h12));
      if (n || part === "minute" || part === "second" || (part === "hour" && !h12)) fields[part] = part === "hour" && h12 ? (n % 12) + (pm ? 12 : 0) : n;
      if (full(part, typed, h12) && at < kinds.length - 1) {
        at++;
        typed = "";
      }
    } else if (/^[ap]$/i.test(e.key) && kinds.includes("dayPeriod")) {
      fields.hour = (fields.hour % 12) + (e.key.toLowerCase() === "p" ? 12 : 0);
    } else if (e.key === "ArrowRight" || SEPARATOR.test(e.key) || (e.key === "Tab" && !e.shiftKey && at < kinds.length - 1)) {
      at = Math.min(at + 1, kinds.length - 1);
      typed = "";
    } else if (e.key === "ArrowLeft" || (e.key === "Tab" && e.shiftKey && at > 0)) {
      at = Math.max(at - 1, 0);
      typed = "";
    } else if (e.key === "Tab" && !e.shiftKey) {
      e.preventDefault();
      leave();
      return;
    } else if (e.key === "ArrowUp" || e.key === "ArrowDown") {
      const by = e.key === "ArrowUp" ? 1 : -1;
      if (part === "dayPeriod") fields.hour = (fields.hour + 12) % 24;
      else if (part === "year") fields.year = Math.max(1, fields.year + by);
      else if (part === "hour" && h12) fields.hour = (((fields.hour % 12) + by + 12) % 12) + (pm ? 12 : 0);
      else {
        const low = part === "month" || part === "day" ? 1 : 0;
        const high = part === "day" ? days(fields.year, fields.month) : max(part, h12);
        fields[part] = ((fields[part] - low + by + high - low + 1) % (high - low + 1)) + low;
      }
      typed = "";
    } else if (e.key === "Backspace" || e.key === "Delete") {
      // The value can't hold an empty part: the next digits replace this one instead.
      typed = "";
    } else return;
    e.preventDefault();
    const next = write(fields, time);
    if (next !== input.value) {
      input.value = next;
      dirty = true;
    }
  });
}
