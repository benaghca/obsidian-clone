import { describe, expect, test } from "vitest";
import { full, partOrder, partSpans, replay, typeDates } from "./dateTyping";

type Listener = (e: never) => void;
const ORDER = ["month", "day", "year"] as const;
// The native field's own limits, written out here rather than taken from the module.
const WIDTH = { month: 2, day: 2, year: 4 };
const MOST = { month: 12, day: 31, year: 9999 };

/**
 * A native en-US date field, as each engine types into it: WebKitGTK rolls every digit into the part
 * it is on; Chromium moves on once the part is full. Arrows and Tab move the part, and so does "/"
 * after a digit; Page Up steps the part. An empty field holds no value until every part is set. `quiet`: no input event when
 * a digit changes nothing. Change events as each engine sends them: WebKitGTK when the field is left,
 * Chromium after each digit that changes the value.
 */
function field(value: string, engine: "webkitgtk" | "chromium", { quiet = false, today = new Date(2026, 11, 10) } = {}) {
  const listeners: Record<string, Listener[]> = {};
  let part = 0;
  let buffer = "";
  let focused = value;
  const classes = new Set<string>();
  // The parts the field holds itself (null: blank, after Backspace). Its value is "" unless all are set,
  // and a field with some parts set but not all is bad input.
  const held: Record<string, string | null> = { year: null, month: null, day: null };
  const input = {
    type: "date",
    step: "",
    lang: "en-US",
    value,
    get validity() {
      const badInput = !this.value && Object.values(held).some((v) => v !== null);
      return { valid: !badInput, badInput };
    },
    classList: { toggle: (c: string, on: boolean) => (on ? classes.add(c) : classes.delete(c)), remove: (c: string) => classes.delete(c) },
    addEventListener: (type: string, fn: Listener) => (listeners[type] ??= []).push(fn),
  };
  const sync = () => {
    // A value set by script (Grove's draft, or going back) sets every part.
    if (input.value) [held.year, held.month, held.day] = input.value.split("-");
    else if (Object.values(held).every((v) => v !== null)) held.year = held.month = held.day = null;
  };
  const fire = (type: string, e: object = {}) => {
    sync();
    listeners[type]?.forEach((fn) => fn(e as never));
    sync();
  };
  const written: string[] = [];
  const cancel = typeDates(input as unknown as HTMLInputElement, () => written.push(input.value), () => today);
  sync();
  const filled = (kind: (typeof ORDER)[number]) => buffer.length >= WIDTH[kind] || +buffer * 10 > MOST[kind];
  const set = () => {
    const was = input.value;
    input.value = Object.values(held).every((v) => v !== null) ? `${held.year}-${held.month}-${held.day}` : "";
    return was === input.value;
  };
  const native = (key: string) => {
    const kind = ORDER[part];
    if (/^\d$/.test(key)) {
      if (Object.values(held).every((v) => v === null)) return;
      buffer = buffer && filled(kind) ? key : buffer + key;
      held[kind] = String(Math.max(1, Math.min(+buffer, MOST[kind]))).padStart(WIDTH[kind], "0");
      const same = set();
      if (!(quiet && same)) fire("input");
      if (engine === "chromium" && !same) fire("change");
      if (engine === "chromium" && filled(kind) && part < 2) {
        part++;
        buffer = "";
      }
    } else if (key === "Backspace" || key === "Delete") {
      held[kind] = null;
      buffer = "";
      if (!set()) fire("input");
      if (engine === "chromium") fire("change");
    } else if (key === "PageUp") {
      held[kind] = String(held[kind] === null ? 1 : (+held[kind]! % MOST[kind]) + 1).padStart(WIDTH[kind], "0");
      buffer = "";
      if (!set()) fire("input");
      if (engine === "chromium") fire("change");
    } else if (key === "ArrowRight" || key === "Tab" || (key === "/" && buffer)) {
      part = Math.min(part + 1, 2);
      buffer = "";
    } else if (key === "ArrowLeft") {
      part = Math.max(part - 1, 0);
      buffer = "";
    }
  };
  const press = (e: object) => {
    let prevented = false;
    fire("keydown", { shiftKey: false, ...e, preventDefault: () => (prevented = true) });
    if (!prevented) native((e as { key: string }).key);
    fire("keyup", { ...e, preventDefault: () => {} });
    return prevented;
  };
  return {
    input,
    written,
    partial: () => classes.has("is-partial"),
    press,
    type: (text: string) => [...text].forEach((key) => press({ key })),
    keys: (keys: string[]) => keys.forEach((key) => press({ key })),
    click: (at: number) => {
      part = at;
      buffer = "";
      fire("mousedown");
    },
    blur: () => {
      if (engine === "webkitgtk" && input.value !== focused) fire("change");
      fire("blur");
      focused = input.value;
    },
    cancel: () => (cancel(), sync()),
    /** A key pressed and not yet let go. */
    hold: (key: string) => {
      let prevented = false;
      fire("keydown", { key, shiftKey: false, preventDefault: () => (prevented = true) });
      if (!prevented) native(key);
    },
    /** Events a script sends, not the field. */
    synthetic: (date: string) => {
      input.value = date;
      fire("input", { isTrusted: false });
      fire("change", { isTrusted: false });
    },
    /** A date chosen in the calendar: no key is down. The field sends nothing if the date is the one it shows. */
    pick: (date: string) => {
      if (date === input.value) return;
      input.value = date;
      fire("input");
      fire("change");
    },
  };
}

/**
 * A datetime-local field (en-US, with seconds): the keys this takes, and digits the field takes
 * itself, given with the value the field then shows (and `change` with it, as Chromium sends).
 */
function clock(value: string, today: Date, lang = "en-US") {
  const listeners: Record<string, Listener[]> = {};
  const classes = new Set<string>();
  const input = {
    type: "datetime-local",
    step: "1",
    lang,
    value,
    validity: { valid: true },
    classList: { toggle: (c: string, on: boolean) => (on ? classes.add(c) : classes.delete(c)), remove: (c: string) => classes.delete(c) },
    addEventListener: (t: string, fn: Listener) => (listeners[t] ??= []).push(fn),
    getBoundingClientRect: () => ({ left: 0, right: 400, width: 400 }),
  };
  const fire = (t: string, e: object = {}) => listeners[t]?.forEach((fn) => fn(e as never));
  const written: string[] = [];
  typeDates(input as unknown as HTMLInputElement, () => written.push(input.value), () => today);
  const key = (key: string, shows?: string, change = false) => {
    let prevented = false;
    fire("keydown", { key, shiftKey: false, preventDefault: () => (prevented = true) });
    if (!prevented && shows !== undefined) {
      input.value = shows;
      fire("input");
      if (change) fire("change");
    }
    fire("keyup", { key, preventDefault: () => {} });
  };
  return {
    input,
    written,
    key,
    type: (keys: string) => [...keys].forEach((k) => key(k)),
    partial: () => classes.has("is-partial"),
    /** Focus from another control, before the field in the page (Tab) or after it (Shift+Tab). */
    focus: (from: "before" | "after") => fire("focus", { relatedTarget: { compareDocumentPosition: () => (from === "before" ? 4 : 2) } }),
    /** A click, at `x` if given (where it lands is only told with `measured`, and no lang). */
    click: (x?: number) => fire("mousedown", x === undefined ? {} : { clientX: x }),
    /** Where `measured` draws a part of the value shown. */
    span: (type: string) => partSpans(input as unknown as HTMLInputElement, true)!.find((p) => p.type === type)!,
    blur: () => fire("blur"),
    /** Events one at a time, for orderings: a key down (not let go), a key up, and the field's input and change. */
    down: (key: string, extra: object = {}) => fire("keydown", { key, shiftKey: false, ...extra, preventDefault: () => {} }),
    up: (key: string, extra: object = {}) => fire("keyup", { key, ...extra, preventDefault: () => {} }),
    send: (shows: string) => {
      input.value = shows;
      fire("input");
      fire("change");
    },
  };
}

/**
 * The page as Grove measures a field's parts (partSpans): every character 8px wide, the field 400px wide
 * with no border or padding, in the default locale (en-US here).
 */
function measured(fn: () => void) {
  const g = globalThis as Record<string, unknown>;
  const was = { document: g.document, getComputedStyle: g.getComputedStyle };
  g.document = { createElement: () => ({ getContext: () => ({ font: "", measureText: (t: string) => ({ width: t.length * 8 }) }) }) };
  g.getComputedStyle = () => ({ fontStyle: "", fontWeight: "", fontSize: "", fontFamily: "", width: "400px", boxSizing: "border-box", borderLeftWidth: "0", paddingLeft: "0", paddingRight: "0", borderRightWidth: "0" });
  try {
    expect(new Intl.DateTimeFormat().resolvedOptions().locale).toBe("en-US");
    fn();
  } finally {
    for (const [k, v] of Object.entries(was)) if (v === undefined) delete g[k];
    else g[k] = v;
  }
}

describe("typing a date as digits", () => {
  test("the field's parts come in the locale's order", () => {
    expect(partOrder(false, false, "en-US")).toEqual({ kinds: ["month", "day", "year"], h12: false });
    expect(partOrder(false, false, "en-GB").kinds).toEqual(["day", "month", "year"]);
    expect(partOrder(false, false, "sv-SE").kinds).toEqual(["year", "month", "day"]);
    expect(partOrder(true, true, "en-US")).toEqual({ kinds: ["month", "day", "year", "hour", "minute", "second", "dayPeriod"], h12: true });
  });

  test("a part is full at its width, or when no digit could follow", () => {
    expect([full("month", "1", false), full("month", "2", false), full("month", "11", false)]).toEqual([false, true, true]);
    expect([full("day", "3", false), full("day", "4", false), full("year", "202", false), full("year", "2026", false)]).toEqual([false, true, false, true]);
    expect([full("hour", "1", true), full("hour", "2", true), full("hour", "2", false), full("minute", "6", false)]).toEqual([false, true, false, true]);
  });

  for (const engine of ["webkitgtk", "chromium"] as const) {
    test(`${engine}: 11032026 over a date is 2026-11-03, written when the field is left`, () => {
      const f = field("2026-12-02", engine);
      f.type("11032026");
      expect(f.input.value).toBe("2026-11-03");
      f.blur();
      // Chromium sends change after each digit; nothing is written until the field is left.
      expect(f.written).toEqual(["2026-11-03"]);
    });

    test(`${engine}: a single-digit month moves on at once (4 then 15 then 2027)`, () => {
      const f = field("2026-12-02", engine);
      f.type("4152027");
      expect(f.input.value).toBe("2027-04-15");
    });

    test(`${engine}: typing into the day part alone changes only the day, then goes on to the year`, () => {
      const f = field("2026-12-02", engine);
      f.click(1);
      f.type("15");
      expect(f.input.value).toBe("2026-12-15");
      f.type("2027");
      expect(f.input.value).toBe("2027-12-15");
    });

    test(`${engine}: a digit its part already shows still fills that part (4 on April, then 15)`, () => {
      for (const quiet of [false, true]) {
        const f = field("2026-04-02", engine, { quiet });
        f.type("415");
        expect([quiet, f.input.value]).toEqual([quiet, "2026-04-15"]);
      }
    });

    test(`${engine}: slashes typed over a date are the field's own and still work`, () => {
      const f = field("2026-12-02", engine);
      f.type("11/03/2026");
      expect(f.input.value).toBe("2026-11-03");
    });
  }

  test("an empty field starts at its first part, shown over today and faint until whole", () => {
    const f = field("", "webkitgtk");
    f.type("11");
    expect([f.input.value, f.partial()]).toEqual(["2026-11-10", true]);
    f.type("032026");
    expect([f.input.value, f.partial()]).toEqual(["2026-11-03", false]);
    f.blur();
    expect(f.written).toEqual(["2026-11-03"]);
  });

  test("a leap day typed into an empty field in a non-leap year is kept until the year makes it real", () => {
    const f = field("", "webkitgtk");
    f.type("0229");
    expect([f.input.value, f.partial()]).toEqual(["2026-02-28", true]);
    f.type("2028");
    expect([f.input.value, f.partial()]).toEqual(["2028-02-29", false]);
    f.blur();
    expect(f.written).toEqual(["2028-02-29"]);
  });

  test("a date that isn't real is not written: the field goes back to what it held", () => {
    const f = field("", "webkitgtk");
    f.type("02292027");
    expect(f.partial()).toBe(true);
    f.blur();
    expect([f.input.value, f.written]).toEqual(["", []]);
  });

  test("a part typed past its range is not cut into a real date: 12/39/2026 and 13/03/2026 save nothing", () => {
    for (const keys of ["12392026", "12/39/2026", "13032026", "13/03/2026", "02302026"]) {
      const f = field("", "webkitgtk");
      f.type(keys);
      expect([keys, f.partial()]).toEqual([keys, true]);
      f.blur();
      expect([keys, f.input.value, f.written]).toEqual([keys, "", []]);
    }
  });

  test("a year of fewer than four digits is unfinished: 11/03/20 saves nothing", () => {
    for (const keys of ["11/03/20", "110320", "11/03/2"]) {
      const f = field("", "webkitgtk");
      f.type(keys);
      f.blur();
      expect([keys, f.input.value, f.written]).toEqual([keys, "", []]);
    }
  });

  test("digits the field took itself are checked the same way: 13 as a month, or a two-digit year, is not written", () => {
    const f = field("2026-04-02", "webkitgtk");
    f.type("13");
    expect(f.input.value).toBe("2026-12-02"); // the field shows its own clamp
    f.blur();
    expect([f.input.value, f.written]).toEqual(["2026-04-02", []]);
    const g = field("2026-04-02", "webkitgtk");
    g.click(2);
    g.type("20");
    g.blur();
    expect([g.input.value, g.written]).toEqual(["2026-04-02", []]);
    const h = field("2026-04-02", "webkitgtk");
    h.type("1305");
    h.blur();
    expect([h.input.value, h.written]).toEqual(["2026-04-02", []]);
  });

  for (const engine of ["webkitgtk", "chromium"] as const) {
    test(`${engine}: a part typed wrong over a date leaves the date saved before: 13 as a month, 39 as a day, nothing written`, () => {
      const f = field("2026-12-02", engine);
      f.type("13");
      f.blur();
      expect([f.input.value, f.written]).toEqual(["2026-12-02", []]);
      const g = field("2026-12-02", engine);
      g.click(1);
      g.type("39");
      g.blur();
      expect([g.input.value, g.written]).toEqual(["2026-12-02", []]);
      const h = field("2026-12-02", engine);
      h.type("1103");
      h.keys(["ArrowLeft", "Backspace"]);
      h.blur();
      expect([h.input.value, h.written]).toEqual(["2026-12-02", []]);
    });
  }

  test("a calendar choice of another day wins over an unfinished draft, and over a part typed wrong", () => {
    const f = field("2026-12-02", "webkitgtk");
    f.type("1103");
    f.keys(["ArrowLeft", "Backspace"]);
    expect(f.input.value).toBe("2026-11-02");
    f.pick("2026-11-15");
    expect(f.written).toEqual(["2026-11-15"]);
    f.blur();
    expect([f.input.value, f.written]).toEqual(["2026-11-15", ["2026-11-15"]]);
    const g = field("2026-12-02", "webkitgtk");
    g.type("13");
    g.pick("2026-12-15");
    g.blur();
    expect([g.input.value, g.written]).toEqual(["2026-12-15", ["2026-12-15"]]);
  });

  test("the calendar sends nothing for the date a draft shows: the draft is left and the date saved before stays", () => {
    const f = field("2026-12-02", "webkitgtk");
    f.type("1103");
    f.keys(["ArrowLeft", "Backspace"]);
    f.pick("2026-11-02");
    expect(f.written).toEqual([]);
    f.blur();
    expect([f.input.value, f.written]).toEqual(["2026-12-02", []]);
  });

  test("a calendar choice is told by no typing on its way, not by a key being down; events a script sends write nothing", () => {
    // The calendar takes the keys while it is open: a key still down from before is no typing.
    const f = field("2026-12-02", "webkitgtk");
    f.type("13");
    f.hold("Enter");
    f.pick("2026-12-15");
    expect(f.written).toEqual(["2026-12-15"]);
    const g = field("2026-12-02", "webkitgtk");
    g.synthetic("2026-05-05");
    expect(g.written).toEqual([]);
  });

  for (const engine of ["webkitgtk", "chromium"] as const) {
    test(`${engine}: Backspace or Delete on a part of a date, left blank, keeps the date saved before; every part cleared clears it`, () => {
      for (const key of ["Backspace", "Delete"]) {
        const f = field("2026-12-02", engine);
        f.click(1);
        f.press({ key });
        expect([key, f.input.value, f.input.validity.badInput]).toEqual([key, "", true]);
        f.blur();
        expect([key, f.input.value, f.written]).toEqual([key, "2026-12-02", []]);
      }
      const g = field("2026-12-02", engine);
      g.press({ key: "Backspace" });
      g.type("4");
      g.blur();
      expect([g.input.value, g.written]).toEqual(["2026-04-02", ["2026-04-02"]]);
      const h = field("2026-12-02", engine);
      for (const at of [0, 1, 2]) {
        h.click(at);
        h.press({ key: "Backspace" });
      }
      h.blur();
      expect([h.input.value, h.written]).toEqual(["", [""]]);
    });
  }

  test("a calendar choice during an unfinished date wins, and leaving doesn't undo it", () => {
    const f = field("2026-12-02", "webkitgtk");
    f.type("1103");
    f.keys(["ArrowLeft", "Backspace"]);
    f.pick("2026-05-05");
    expect(f.written).toEqual(["2026-05-05"]);
    f.blur();
    expect([f.input.value, f.written]).toEqual(["2026-05-05", ["2026-05-05"]]);
  });

  test("slashes after a part that moved on by itself don't skip the next part", () => {
    const f = field("", "webkitgtk");
    f.type("11/03/2026");
    expect(f.input.value).toBe("2026-11-03");
    const g = field("", "webkitgtk");
    g.type("4/5/2027");
    expect(g.input.value).toBe("2027-04-05");
  });

  test("an unfinished entry in an empty field writes nothing: one digit, or a day typed alone", () => {
    for (const keys of ["0", "1", "15", "1103"]) {
      const f = field("", "webkitgtk");
      f.type(keys);
      f.blur();
      expect([keys, f.input.value, f.written]).toEqual([keys, "", []]);
    }
  });

  test("once it fills the parts itself, arrows, separators and Up act on its part", () => {
    const f = field("2026-12-02", "webkitgtk");
    f.type("11032027");
    expect(f.input.value).toBe("2027-11-03");
    f.keys(["ArrowLeft", "ArrowUp"]);
    expect(f.input.value).toBe("2027-11-04");
    f.keys(["ArrowLeft", "ArrowLeft", "0", "1"]);
    expect(f.input.value).toBe("2027-01-04");
    f.keys(["ArrowRight", "ArrowDown"]);
    expect(f.input.value).toBe("2026-01-04");
  });

  test("Backspace blanks the part: faint, and left that way the field goes back to the value last saved", () => {
    const f = field("2026-12-02", "webkitgtk");
    f.type("1103");
    f.keys(["ArrowLeft", "Backspace"]);
    expect(f.partial()).toBe(true);
    f.blur();
    expect([f.input.value, f.written]).toEqual(["2026-12-02", []]);
    const g = field("2026-12-02", "webkitgtk");
    g.type("1103");
    g.keys(["ArrowLeft", "Delete", "2", "8"]);
    expect([g.input.value, g.partial()]).toEqual(["2026-11-28", false]);
  });

  test("a click starts over: unfinished at the first blank part, finished from the part clicked", () => {
    // A whole draft isn't written on the click: the field types on over it, and leaving writes it.
    const f = field("2026-12-02", "webkitgtk");
    f.type("1103");
    f.click(2);
    expect([f.input.value, f.written]).toEqual(["2026-11-03", []]);
    f.type("2030");
    expect([f.input.value, f.written]).toEqual(["2030-11-03", []]);
    f.blur();
    expect(f.written).toEqual(["2030-11-03"]);
    const g = field("", "webkitgtk");
    g.type("11");
    g.click(2);
    g.type("03");
    expect([g.input.value, g.partial()]).toEqual(["2026-11-03", true]);
  });

  test("a click on a whole draft keeps the date saved before until the field is left", () => {
    // Left as it is: the draft is written then.
    const f = field("2026-12-02", "webkitgtk");
    f.type("1103");
    f.click(0);
    expect(f.written).toEqual([]);
    f.blur();
    expect([f.input.value, f.written]).toEqual(["2026-11-03", ["2026-11-03"]]);
    // A part then cleared in the field and left blank, or typed wrong: the date saved before.
    const g = field("2026-12-02", "webkitgtk");
    g.type("1103");
    g.click(1);
    g.keys(["Backspace"]);
    g.blur();
    expect([g.input.value, g.written]).toEqual(["2026-12-02", []]);
    const h = field("2026-12-02", "webkitgtk");
    h.type("1103");
    h.click(0);
    h.type("13");
    h.blur();
    expect([h.input.value, h.written]).toEqual(["2026-12-02", []]);
    // The click opened the calendar: dismissed, nothing is written; a day chosen there is written at once.
    const i = field("2026-12-02", "webkitgtk");
    i.type("1103");
    i.click(0);
    i.pick("2026-11-20");
    expect(i.written).toEqual(["2026-11-20"]);
    i.blur();
    expect([i.input.value, i.written]).toEqual(["2026-11-20", ["2026-11-20"]]);
  });

  test("a key the draft leaves to the field (Page Up) hands the draft to the field: the part it changed is the field's, the rest keeps its verdict", () => {
    // A whole draft, 11/03 over 12/02/2026; the field is still on the month, where its own digits went.
    // Page Up steps it to 12, and leaving writes what the field shows.
    const f = field("2026-12-02", "webkitgtk");
    f.type("1103");
    f.keys(["PageUp"]);
    expect([f.input.value, f.written]).toEqual(["2026-12-03", []]);
    f.blur();
    expect(f.written).toEqual(["2026-12-03"]);
    // Then Right and 15, typed by the field into the day: the draft doesn't draw over them.
    const g = field("2026-12-02", "webkitgtk");
    g.type("1103");
    g.keys(["PageUp", "ArrowRight"]);
    g.type("15");
    expect([g.input.value, g.written]).toEqual(["2026-12-15", []]);
    g.blur();
    expect(g.written).toEqual(["2026-12-15"]);
    // An unfinished draft (the day cleared) over 10/09/2026: Page Up steps the month, the day is still
    // blank, and leaving goes back to the date saved before.
    const h = field("2026-10-09", "webkitgtk");
    h.type("1103");
    h.keys(["ArrowLeft", "Backspace", "PageUp"]);
    expect(h.input.value).toBe("2026-12-09");
    h.blur();
    expect([h.input.value, h.written]).toEqual(["2026-10-09", []]);
    // The same, then the day typed in the field: written on leaving.
    const i = field("2026-10-09", "webkitgtk");
    i.type("1103");
    i.keys(["ArrowLeft", "Backspace", "PageUp", "ArrowRight"]);
    i.type("15");
    i.blur();
    expect([i.input.value, i.written]).toEqual(["2026-12-15", ["2026-12-15"]]);
  });

  test("a datetime takes its time parts and AM or PM; a colon after an hour that moved on doesn't skip the minutes", () => {
    const c = clock("", new Date(2026, 11, 10, 8, 15));
    c.type("11032026 09:45:00p");
    c.blur();
    expect(c.written).toEqual(["2026-11-03T21:45"]);
  });

  test("an empty datetime takes a time to the minute: seconds may be left out", () => {
    const c = clock("", new Date(2026, 11, 10, 8, 15, 30));
    c.type("11/03/2026 09:45P");
    c.blur();
    expect(c.written).toEqual(["2026-11-03T21:45"]);
  });

  test("seconds: cleared ones are none, minutes typed again drop the old ones, a day typed alone keeps them", () => {
    const over = (keys: string[]) => {
      const c = clock("2026-12-02T08:15:37", new Date(2026, 11, 10, 8, 15));
      c.key("1", "2026-01-02T08:15:37");
      c.key("1", "2026-11-02T08:15:37");
      keys.forEach((k) => c.key(k));
      c.blur();
      return c.written;
    };
    expect(over([..."0320260945", "Backspace", "p"])).toEqual(["2026-11-03T21:45"]);
    expect(over([..."0320260945p"])).toEqual(["2026-11-03T21:45"]);
    expect(over([..."032026094530p"])).toEqual(["2026-11-03T21:45:30"]);
    const c = clock("2026-12-02T08:15:37", new Date(2026, 11, 10, 8, 15));
    c.key("1", "2026-12-01T08:15:37");
    c.key("5", "2026-12-15T08:15:37");
    c.type("2027");
    c.blur();
    expect(c.written).toEqual(["2027-12-15T08:15:37"]);
  });

  test("seconds typed past their range (69) are refused, and a click goes back to them", () => {
    const c = clock("", new Date(2026, 11, 10, 8, 15));
    c.type("11/03/2026 09:45:69P");
    expect(c.partial()).toBe(true);
    c.click();
    c.type("30");
    expect(c.partial()).toBe(false);
    c.blur();
    expect(c.written).toEqual(["2026-11-03T21:45:30"]);
    const d = clock("", new Date(2026, 11, 10, 8, 15));
    d.type("11/03/2026 09:45:69P");
    d.blur();
    expect([d.input.value, d.written]).toEqual(["", []]);
  });

  test("minutes typed alone keep the seconds, and so do seconds set with an arrow", () => {
    // Month and day typed again as they were, then over to the minutes.
    const c = clock("2026-12-02T08:15:37", new Date(2026, 11, 10, 8, 15));
    c.key("1", "2026-01-02T08:15:37");
    c.key("2", "2026-12-02T08:15:37");
    c.type("02");
    c.key("ArrowRight");
    c.key("ArrowRight");
    c.type("45");
    c.blur();
    expect(c.written).toEqual(["2026-12-02T08:45:37"]);
    // Every part typed again, with the seconds stepped up first.
    const d = clock("2026-12-02T08:15:37", new Date(2026, 11, 10, 8, 15));
    d.key("1", "2026-01-02T08:15:37");
    d.key("1", "2026-11-02T08:15:37");
    d.type("03202609");
    d.key("ArrowRight");
    d.key("ArrowUp");
    d.key("ArrowLeft");
    d.type("45p");
    d.blur();
    expect(d.written).toEqual(["2026-11-03T21:45:38"]);
  });

  test("a digit after seconds the field filled itself (a 6) is theirs, so 69 is refused", () => {
    const c = clock("2026-12-02T08:15:37", new Date(2026, 11, 10, 8, 15));
    c.key("6", "2026-12-02T08:15:06");
    c.key("9");
    expect(c.partial()).toBe(true);
    c.blur();
    expect([c.input.value, c.written]).toEqual(["2026-12-02T08:15:37", []]);
  });

  test("24-hour seconds typed by the field itself, caret on them from the start: 69 is refused", () => {
    // Five Rights to the seconds (day, month, year, hour, minute, second in en-GB); the field rolls the 9
    // into the seconds (09), or changes nothing and sends no input event.
    for (const nine of ["2026-12-02T08:15:09", undefined]) {
      const c = clock("2026-12-02T08:15:37", new Date(2026, 11, 10, 8, 15), "en-GB");
      for (let i = 0; i < 5; i++) c.key("ArrowRight");
      c.key("6", "2026-12-02T08:15:06", true);
      c.key("9", nine, true);
      expect(c.written).toEqual([]);
      c.blur();
      expect([nine, c.input.value, c.written]).toEqual([nine, "2026-12-02T08:15:37", []]);
    }
    const d = clock("2026-12-02T08:15:37", new Date(2026, 11, 10, 8, 15), "en-GB");
    for (let i = 0; i < 5; i++) d.key("ArrowRight");
    d.key("4", "2026-12-02T08:15:04", true);
    d.key("5", "2026-12-02T08:15:45", true);
    d.blur();
    expect(d.written).toEqual(["2026-12-02T08:15:45"]);
  });

  test("a click on another part after a digit the field took silently keeps that digit's part wrong", () => {
    // en-GB, caret on the seconds: the 6 shows 06, the 9 changes nothing and sends no input event; then a
    // click on the day, and leaving.
    const c = clock("2026-12-02T08:15:37", new Date(2026, 11, 10, 8, 15), "en-GB");
    for (let i = 0; i < 5; i++) c.key("ArrowRight");
    c.key("6", "2026-12-02T08:15:06", true);
    c.key("9");
    c.click();
    c.blur();
    expect([c.input.value, c.written]).toEqual(["2026-12-02T08:15:37", []]);
  });

  test("typing is told by the key that made it: another key's keyup doesn't end it, and a key left down doesn't outlast a click or another key", () => {
    // p down on AM/PM; Right (pressed before it) let go; then p's input and change. Typing: written on leaving.
    const c = clock("2026-12-02T08:15:37", new Date(2026, 11, 10, 8, 15));
    for (let i = 0; i < 5; i++) c.key("ArrowRight");
    c.down("ArrowRight");
    c.down("p");
    c.up("ArrowRight");
    c.send("2026-12-02T20:15:37");
    c.up("p");
    expect(c.written).toEqual([]);
    c.blur();
    expect(c.written).toEqual(["2026-12-02T20:15:37"]);
    // The same after 13 in the month: leaving keeps the date.
    const d = clock("2026-12-02T08:15:37", new Date(2026, 11, 10, 8, 15));
    d.key("1", "2026-01-02T08:15:37", true);
    d.key("3", "2026-12-02T08:15:37", true);
    for (let i = 0; i < 6; i++) d.key("ArrowRight");
    d.down("p");
    d.up("3");
    d.send("2026-12-02T20:15:37");
    d.up("p");
    d.blur();
    expect([d.input.value, d.written]).toEqual(["2026-12-02T08:15:37", []]);
    // Up held without a change, then the calendar opened by a click on its button, or by Alt+Down: the
    // choice is written at once.
    for (const open of ["click", "alt"]) {
      const e = clock("2026-12-02T08:15:37", new Date(2026, 11, 10, 8, 15));
      e.down("ArrowUp");
      if (open === "click") e.click();
      else e.down("ArrowDown", { altKey: true });
      e.send("2026-12-15T08:15:37");
      expect([open, e.written]).toEqual([open, ["2026-12-15T08:15:37"]]);
    }
    // Space changes no date (WebKitGTK opens the calendar on it): a choice while it is down is written.
    const f = clock("2026-12-02T08:15:37", new Date(2026, 11, 10, 8, 15));
    f.down(" ");
    f.send("2026-12-15T08:15:37");
    expect(f.written).toEqual(["2026-12-15T08:15:37"]);
  });

  test("a key that isn't typing doesn't end another key's typing: Shift, Alt, F2 and Tab between parts", () => {
    // p down on AM/PM, then another key down, then p's input and change, then p up: typing, written on leaving.
    const keys: [string, object][] = [["Shift", { shiftKey: true }], ["Alt", { altKey: true }], ["F2", {}], ["Tab", {}], ["Escape", {}], ["ArrowDown", { ctrlKey: true }]];
    for (const [other, extra] of keys) {
      const c = clock("2026-12-02T08:15:37", new Date(2026, 11, 10, 8, 15));
      for (let i = 0; i < 6; i++) c.key("ArrowRight");
      c.down("p", { code: "KeyP" });
      c.down(other, extra);
      c.send("2026-12-02T20:15:37");
      c.up("p", { code: "KeyP" });
      expect([other, c.written]).toEqual([other, []]);
      c.blur();
      expect([other, c.written]).toEqual([other, ["2026-12-02T20:15:37"]]);
      // After 13 in the month: leaving keeps the date, and nothing is written before it.
      const d = clock("2026-12-02T08:15:37", new Date(2026, 11, 10, 8, 15));
      d.key("1", "2026-01-02T08:15:37", true);
      d.key("3", "2026-12-02T08:15:37", true);
      for (let i = 0; i < 6; i++) d.key("ArrowRight");
      d.down("p", { code: "KeyP" });
      d.down(other, extra);
      d.send("2026-12-02T20:15:37");
      d.up("p", { code: "KeyP" });
      d.blur();
      expect([other, d.input.value, d.written]).toEqual([other, "2026-12-02T08:15:37", []]);
    }
    // Two keys down before either's input: both inputs are typing.
    const e = clock("2026-12-02T08:15:37", new Date(2026, 11, 10, 8, 15));
    for (let i = 0; i < 6; i++) e.key("ArrowRight");
    e.down("p", { code: "KeyP" });
    e.down("ArrowUp", { code: "ArrowUp" });
    e.send("2026-12-02T20:15:37");
    e.send("2026-12-02T08:15:37");
    e.up("p", { code: "KeyP" });
    e.up("ArrowUp", { code: "ArrowUp" });
    expect(e.written).toEqual([]);
  });

  test("a part a draft handed to the field left wrong is right once the field or a new draft sets it", () => {
    // An empty datetime typed to the minute, AM/PM blank (shown as AM, from the clock); Page Up then steps
    // the month in the field. AM/PM stays wrong, greyed.
    const handed = () => {
      const c = clock("", new Date(2026, 11, 10, 8, 15));
      c.type("110320260945");
      expect(c.input.value).toBe("2026-11-03T09:45");
      c.down("PageUp", { code: "PageUp" });
      c.send("2026-12-03T09:45");
      c.up("PageUp", { code: "PageUp" });
      expect(c.partial()).toBe(true);
      return c;
    };
    // p typed into AM/PM by the field: written on leaving.
    const c = handed();
    c.key("p", "2026-12-03T21:45", true);
    expect([c.partial(), c.written]).toEqual([false, []]);
    c.blur();
    expect(c.written).toEqual(["2026-12-03T21:45"]);
    // Left so, leaving goes back to the empty value.
    const d = handed();
    d.blur();
    expect([d.input.value, d.written]).toEqual(["", []]);
    // The field types the hour (1, then 10), Grove takes the minutes (30), then p: Grove's AM/PM sets it.
    const e = handed();
    e.key("1", "2026-12-03T01:45", true);
    e.key("0", "2026-12-03T10:45", true);
    e.type("30p");
    e.blur();
    expect(e.written).toEqual(["2026-12-03T22:30"]);
    // A numeric part: the day cleared in a draft over a date, Page Up in the field, then Up on the day
    // in the field.
    // The field types 11 in the month, Grove the day (03); Left and Backspace blank the day (shown 02).
    const f = clock("2026-12-02T08:15:37", new Date(2026, 11, 10, 8, 15));
    f.key("1", "2026-01-02T08:15:37", true);
    f.key("1", "2026-11-02T08:15:37", true);
    f.type("03");
    f.key("ArrowLeft");
    f.key("Backspace");
    expect(f.input.value).toBe("2026-11-02T08:15:37");
    f.down("PageUp", { code: "PageUp" });
    f.send("2026-12-02T08:15:37");
    f.up("PageUp", { code: "PageUp" });
    expect(f.partial()).toBe(true);
    f.key("ArrowRight"); // the field, on the month it stepped, moves to the day
    f.key("ArrowUp", "2026-12-03T08:15:37", true);
    f.blur();
    expect(f.written).toEqual(["2026-12-03T08:15:37"]);
  });

  describe("a part cleared in the field after a draft is handed to it, then set again, is told against the last whole value", () => {
    // As above: an empty datetime typed to the minute, AM/PM blank, Page Up in the field; AM/PM stays wrong.
    type Clock = ReturnType<typeof clock>;
    // From the month the field stepped, six Rights to AM/PM.
    const amPm = (c: Clock) => {
      for (let i = 0; i < 6; i++) c.key("ArrowRight");
    };
    const handed = (typing = (c: Clock) => c.type("110320260945"), shows = "2026-11-03T09:45", paged = "2026-12-03T09:45") => {
      const c = clock("", new Date(2026, 11, 10, 8, 15));
      typing(c);
      expect(c.input.value).toBe(shows);
      c.down("PageUp", { code: "PageUp" });
      c.send(paged);
      c.up("PageUp", { code: "PageUp" });
      expect(c.partial()).toBe(true);
      return c;
    };
    test("AM/PM cleared (no value), then p: whole again, AM/PM set, written on leaving", () => {
      const c = handed();
      amPm(c);
      c.key("Backspace", "", true);
      c.key("p", "2026-12-03T21:45", true);
      expect([c.partial(), c.written]).toEqual([false, []]);
      c.blur();
      expect(c.written).toEqual(["2026-12-03T21:45"]);
    });
    test("AM/PM cleared, then a, the AM it showed before: the letter set it", () => {
      const c = handed();
      amPm(c);
      c.key("Backspace", "", true);
      c.key("a", "2026-12-03T09:45", true);
      c.blur();
      expect(c.written).toEqual(["2026-12-03T09:45"]);
    });
    test("another part still wrong (the day left blank in the draft) stays wrong: leaving goes back", () => {
      // 11, Right, the year and time: the day blank, shown as today's 10.
      const c = handed(
        (c) => {
          c.type("11");
          c.key("ArrowRight");
          c.type("20260945");
        },
        "2026-11-10T09:45",
        "2026-12-10T09:45",
      );
      amPm(c);
      c.key("Backspace", "", true);
      c.key("p", "2026-12-10T21:45", true);
      expect(c.partial()).toBe(true);
      c.blur();
      expect([c.input.value, c.written]).toEqual(["", []]);
    });
    test("a numeric part: the day cleared in the field and 5 typed there sets it", () => {
      // The day cleared in a draft over a date (the field types 11 in the month, Grove the day, Left and
      // Backspace blank it), Page Up in the field; then the day cleared in the field, and 5.
      const c = clock("2026-12-02T08:15:37", new Date(2026, 11, 10, 8, 15));
      c.key("1", "2026-01-02T08:15:37", true);
      c.key("1", "2026-11-02T08:15:37", true);
      c.type("03");
      c.key("ArrowLeft");
      c.key("Backspace");
      c.down("PageUp", { code: "PageUp" });
      c.send("2026-12-02T08:15:37");
      c.up("PageUp", { code: "PageUp" });
      expect(c.partial()).toBe(true);
      c.key("ArrowRight"); // the field, on the month it stepped, moves to the day
      c.key("Backspace", "", true);
      c.key("5", "2026-12-05T08:15:37", true);
      expect(c.partial()).toBe(false);
      c.blur();
      expect(c.written).toEqual(["2026-12-05T08:15:37"]);
    });
    test("a click in the field after the handoff keeps it greyed while AM/PM is still wrong", () => {
      const c = handed();
      c.click();
      expect(c.partial()).toBe(true);
      c.blur();
      expect(c.written).toEqual([]);
    });
  });

  describe("a day past its month's end stays wrong when a draft with another part wrong is handed to the field", () => {
    // 02/31/2026 09:45, AM/PM blank: shown as February 28, AM. Page Up steps the month in the field to
    // March, the day carried over as 28; p then sets AM/PM.
    const handed = () => {
      const c = clock("", new Date(2026, 11, 10, 8, 15));
      c.type("023120260945");
      expect(c.input.value).toBe("2026-02-28T09:45");
      c.down("PageUp", { code: "PageUp" });
      c.send("2026-03-28T09:45");
      c.up("PageUp", { code: "PageUp" });
      c.key("p", "2026-03-28T21:45", true);
      return c;
    };
    test("the day was never typed as a real one: leaving goes back to the empty value", () => {
      const c = handed();
      expect(c.partial()).toBe(true);
      c.blur();
      expect([c.input.value, c.written]).toEqual(["", []]);
    });
    test("the day then set in the field: written", () => {
      const c = handed();
      c.key("ArrowRight"); // the field, on the month it stepped, moves to the day
      c.key("ArrowUp", "2026-03-29T21:45", true);
      expect(c.partial()).toBe(false);
      c.blur();
      expect(c.written).toEqual(["2026-03-29T21:45"]);
    });
  });

  describe("a part set again in the field is the part the field is on, when that is known", () => {
    // 10/05/2026 08:05:37: the field types 11 in the month, Grove the day (03); Left and Backspace blank the
    // day (shown 05, as before), and Page Up steps the month in the field. The day stays wrong, and the
    // field is on the month.
    const handed = () => {
      const c = clock("2026-10-05T08:05:37", new Date(2026, 11, 10, 8, 15));
      c.key("1", "2026-01-05T08:05:37", true);
      c.key("1", "2026-11-05T08:05:37", true);
      c.type("03");
      c.key("ArrowLeft");
      c.key("Backspace");
      expect(c.input.value).toBe("2026-11-05T08:05:37");
      c.down("PageUp", { code: "PageUp" });
      c.send("2026-12-05T08:05:37");
      c.up("PageUp", { code: "PageUp" });
      expect(c.partial()).toBe(true);
      return c;
    };
    test("Right to the day, Backspace, 5: the value is what it was, and the day is set", () => {
      const c = handed();
      c.key("ArrowRight");
      c.key("Backspace", "", true);
      c.key("5", "2026-12-05T08:05:37", true);
      expect(c.partial()).toBe(false);
      c.blur();
      expect(c.written).toEqual(["2026-12-05T08:05:37"]);
    });
    test("after a click the part isn't known: 5 set again in the day or the minutes; in the minutes the day is still wrong, so it stays wrong", () => {
      const c = handed();
      c.click();
      c.key("Backspace", "", true);
      c.key("5", "2026-12-05T08:05:37", true);
      expect(c.partial()).toBe(true);
      c.blur();
      expect([c.input.value, c.written]).toEqual(["2026-10-05T08:05:37", []]);
    });
    test("the day and the month cleared, 1 in the month, Right, 05 in the day: each digit is its own part's", () => {
      // The 1 goes in while the day is still blank (no value); the day's 05 then gives the field its
      // value, and is the day's, not the month's that changed across the gap.
      const c = handed();
      c.key("ArrowRight");
      c.key("Backspace", "", true);
      c.key("ArrowLeft");
      c.key("Backspace", "", true);
      c.key("1", "", true);
      c.key("ArrowRight");
      c.key("0", "", true);
      c.key("5", "2026-01-05T08:05:37", true);
      expect(c.partial()).toBe(false);
      c.blur();
      expect(c.written).toEqual(["2026-01-05T08:05:37"]);
    });
    test("13 typed in the cleared month while the day is blank is still wrong once the day gives the field its value", () => {
      const c = handed();
      c.key("ArrowRight");
      c.key("Backspace", "", true);
      c.key("ArrowLeft");
      c.key("Backspace", "", true);
      c.key("1", "", true);
      c.key("3", "", true);
      c.key("ArrowRight");
      c.key("0", "", true);
      c.key("5", "2026-12-05T08:05:37", true);
      expect(c.partial()).toBe(true);
      c.blur();
      expect([c.input.value, c.written]).toEqual(["2026-10-05T08:05:37", []]);
    });
    test("after a click the part isn't known, and a digit that changes one part sets it", () => {
      const c = handed();
      c.click();
      c.key("7", "2026-12-07T08:05:37", true);
      expect(c.partial()).toBe(false);
      c.blur();
      expect(c.written).toEqual(["2026-12-07T08:05:37"]);
    });
    // A date with nothing wrong: click (the part isn't known), the month and the day cleared, then digits
    // typed while the field has no value. Each run of digits is looked for in the value the field ends with.
    // As in WebKitGTK (real app, r12 probe): the month's digits leave it blank, the day's 0 makes the field
    // whole again with the day shown as 01.
    const cleared = (month: string, day: [string, string][], value = "2026-12-02T08:15:37") => {
      const c = clock(value, new Date(2026, 11, 10, 8, 15));
      c.click();
      c.key("Backspace", "", true);
      c.key("ArrowRight");
      c.key("Backspace", "", true);
      c.key("ArrowLeft");
      for (const d of month) c.key(d, "", true);
      c.key("ArrowRight");
      for (const [d, shows] of day) c.key(d, shows, true);
      return c;
    };
    test("after a click, the month and the day cleared, then 1 and 05: written as January 5", () => {
      const c = cleared("1", [["0", "2026-01-01T08:15:37"], ["5", "2026-01-05T08:15:37"]]);
      expect(c.partial()).toBe(false);
      c.blur();
      expect(c.written).toEqual(["2026-01-05T08:15:37"]);
    });
    test("after 1 and 0 the day is begun, not set: leaving then goes back", () => {
      const c = cleared("1", [["0", "2026-01-01T08:15:37"]]);
      expect(c.partial()).toBe(true);
      c.blur();
      expect([c.input.value, c.written]).toEqual(["2026-12-02T08:15:37", []]);
    });
    test("the same with 1 and 02 (the day as it was): written as January 2", () => {
      const c = cleared("1", [["0", "2026-01-01T08:15:37"], ["2", "2026-01-02T08:15:37"]]);
      expect(c.partial()).toBe(false);
      c.blur();
      expect(c.written).toEqual(["2026-01-02T08:15:37"]);
    });
    test("the same with 1 and 05, the value back only at the 5 (no input for the 0): written as January 5", () => {
      const c = cleared("1", [["0", ""], ["5", "2026-01-05T08:15:37"]]);
      expect(c.partial()).toBe(false);
      c.blur();
      expect(c.written).toEqual(["2026-01-05T08:15:37"]);
    });
    test("the same with 13 and 05, the month shown as 12: 13 is nowhere in the value, so leaving goes back", () => {
      const c = cleared("13", [["0", "2026-12-01T08:15:37"], ["5", "2026-12-05T08:15:37"]]);
      expect(c.partial()).toBe(true);
      c.blur();
      expect([c.input.value, c.written]).toEqual(["2026-12-02T08:15:37", []]);
    });
    test("13 and 05 with the minutes at 13: 13 can't have gone in the minutes, so the month is wrong and leaving goes back", () => {
      const c = cleared("13", [["0", "2026-12-01T08:13:37"], ["5", "2026-12-05T08:13:37"]], "2026-12-02T08:13:37");
      expect(c.partial()).toBe(true);
      c.blur();
      expect([c.input.value, c.written]).toEqual(["2026-12-02T08:13:37", []]);
    });
    test("1 in the month, Backspace, 2, Right, 05 (the day still blank): the 1 was taken back, written as February 5", () => {
      const c = clock("2026-12-02T08:15:37", new Date(2026, 11, 10, 8, 15));
      c.click();
      c.key("Backspace", "", true);
      c.key("ArrowRight");
      c.key("Backspace", "", true);
      c.key("ArrowLeft");
      c.key("1", "", true);
      c.key("Backspace", "", true);
      c.key("2", "", true);
      c.key("ArrowRight");
      c.key("0", "2026-02-01T08:15:37", true);
      c.key("5", "2026-02-05T08:15:37", true);
      expect(c.partial()).toBe(false);
      c.blur();
      expect(c.written).toEqual(["2026-02-05T08:15:37"]);
    });
    test("1 in the month, Right, Up in the blank day (the field sets it to 1): a step sets its part, written as January 1", () => {
      const c = clock("2026-12-02T08:15:37", new Date(2026, 11, 10, 8, 15));
      c.click();
      c.key("Backspace", "", true);
      c.key("ArrowRight");
      c.key("Backspace", "", true);
      c.key("ArrowLeft");
      c.key("1", "", true);
      c.key("ArrowRight");
      c.key("ArrowUp", "2026-01-01T08:15:37", true);
      expect(c.partial()).toBe(false);
      c.blur();
      expect(c.written).toEqual(["2026-01-01T08:15:37"]);
    });
    // Review r14: on 12/02 08:01, the day cleared and a lone 0 typed (shown 01, the day begun: wrong).
    const begun = () => {
      const c = clock("2026-12-02T08:01:37", new Date(2026, 11, 10, 8, 15));
      c.click();
      c.key("Backspace", "", true);
      c.key("0", "2026-12-01T08:01:37", true);
      expect(c.partial()).toBe(true);
      return c;
    };
    test("then a click, Backspace, 1: it may have gone in the minutes (01 as they were), so the day stays wrong and nothing is written", () => {
      const c = begun();
      c.click();
      c.key("Backspace", "", true);
      c.key("1", "2026-12-01T08:01:37", true);
      expect(c.partial()).toBe(true);
      c.blur();
      expect([c.input.value, c.written]).toEqual(["2026-12-02T08:01:37", []]);
    });
    test("then Backspace, 1 with no click: the field is still on the day, which is set: written as December 1", () => {
      const c = begun();
      c.key("Backspace", "", true);
      c.key("1", "2026-12-01T08:01:37", true);
      expect(c.partial()).toBe(false);
      c.blur();
      expect(c.written).toEqual(["2026-12-01T08:01:37"]);
    });
    test("month and day cleared, 1 in the month, a click (the day still blank), 05: the 1 still counts, written as January 5", () => {
      const c = clock("2026-12-02T08:15:37", new Date(2026, 11, 10, 8, 15));
      c.click();
      c.key("Backspace", "", true);
      c.key("ArrowRight");
      c.key("Backspace", "", true);
      c.key("ArrowLeft");
      c.key("1", "", true);
      c.click();
      c.key("0", "2026-01-01T08:15:37", true);
      c.key("5", "2026-01-05T08:15:37", true);
      expect(c.partial()).toBe(false);
      c.blur();
      expect(c.written).toEqual(["2026-01-05T08:15:37"]);
    });
    test("13 in the cleared month, Page Up the field ignores (WebKitGTK), Right, 05, the minutes at 13: still wrong, nothing written", () => {
      const c = clock("2026-12-02T08:13:37", new Date(2026, 11, 10, 8, 15));
      c.click();
      c.key("Backspace", "", true);
      c.key("ArrowRight");
      c.key("Backspace", "", true);
      c.key("ArrowLeft");
      c.key("1", "", true);
      c.key("3", "", true);
      c.key("PageUp");
      c.key("ArrowRight");
      c.key("0", "2026-12-01T08:13:37", true);
      c.key("5", "2026-12-05T08:13:37", true);
      expect(c.partial()).toBe(true);
      c.blur();
      expect([c.input.value, c.written]).toEqual(["2026-12-02T08:13:37", []]);
    });
    test("1 in the month, four clicks while the day is blank, 05: written as January 5", () => {
      const c = clock("2026-12-02T08:15:37", new Date(2026, 11, 10, 8, 15));
      c.click();
      c.key("Backspace", "", true);
      c.key("ArrowRight");
      c.key("Backspace", "", true);
      c.key("ArrowLeft");
      c.key("1", "", true);
      for (let i = 0; i < 4; i++) {
        c.click();
        c.key("Escape");
      }
      c.key("0", "2026-01-01T08:15:37", true);
      c.key("5", "2026-01-05T08:15:37", true);
      expect(c.partial()).toBe(false);
      c.blur();
      expect(c.written).toEqual(["2026-01-05T08:15:37"]);
    });
    // Review r16: the year cleared with the field's part not known (reached by Tab), then a click and a
    // digit in each of month, day, hour and minute, then a click and 2027 in the year: every replay state
    // that fits so far is carried to the end, so the whole edit is written.
    test("the year cleared, a click and a digit in four other parts, then 2027 in the year: written", () => {
      const c = clock("2026-12-02T08:15:37", new Date(2026, 11, 10, 8, 15));
      c.key("Backspace", "", true);
      for (const digit of "1234") {
        c.click();
        c.key("Escape");
        c.key(digit, "", true);
      }
      c.click();
      c.key("Escape");
      c.key("2", "0002-01-02T03:04:37", true);
      c.key("0", "0020-01-02T03:04:37", true);
      c.key("2", "0202-01-02T03:04:37", true);
      expect(c.partial()).toBe(true);
      c.key("7", "2027-01-02T03:04:37", true);
      expect(c.partial()).toBe(false);
      c.blur();
      expect(c.written).toEqual(["2027-01-02T03:04:37"]);
    });
    // The work a key costs is bounded. The year cleared, then clicks each with a digit (on AM/PM, which takes
    // none), then a click and 2027 in the year: written, no key taking long. A hundred clicks each with 0
    // run past the replay's budget (review r17): not knowing every way isn't a sign the edit is wrong, so
    // it is still written. Then Up fifty times with nothing clicked (review r18): the trail is decided once,
    // so no step plays it again, each step stays quick, and the stepped value is written.
    for (const [pairs, digits] of [[10, "0123456789"], [40, "0123456789"], [100, "0"], [195, "0"]] as const) {
      test(`${pairs} clicks with a digit while the field has no value, then the year: each key quick, written`, () => {
        const c = clock("2026-12-02T08:15:37", new Date(2026, 11, 10, 8, 15));
        c.key("Backspace", "", true);
        let slowest = 0;
        const timed = (fn: () => void) => {
          const start = performance.now();
          fn();
          slowest = Math.max(slowest, performance.now() - start);
        };
        for (let i = 0; i < pairs; i++) {
          timed(() => c.click());
          timed(() => c.key("Escape"));
          timed(() => c.key(digits[i % digits.length], "", false));
        }
        timed(() => c.click());
        timed(() => c.key("Escape"));
        for (const [digit, shows] of [["2", "0002"], ["0", "0020"], ["2", "0202"], ["7", "2027"]]) timed(() => c.key(digit, `${shows}-12-02T08:15:37`, true));
        expect(c.partial()).toBe(false);
        // Ten are worked out way by way; a hundred and more run past the budget (forty do too, with every way
        // counted). 195 is near the keys a trail keeps (600): the most a replay past the budget walks.
        const out = replay?.out;
        const runs = replay?.runs;
        for (let year = 2028; year < 2078; year++) timed(() => c.key("ArrowUp", `${year}-12-02T08:15:37`));
        timed(() => c.blur());
        console.log(`${pairs} clicks with a digit, then the year, then Up fifty times: slowest event ${slowest.toFixed(1)}ms`);
        expect(c.written).toEqual(["2077-12-02T08:15:37"]);
        expect(slowest).toBeLessThan(50);
        if (pairs !== 40) expect(out).toBe(pairs >= 100);
        expect(runs).toBeTypeOf("number");
        expect(replay.runs).toBe(runs);
      });
    }
    // Past the budget (set to nothing here, so every replay is): each part by what it may come to in any way.
    // 13 typed in the month still makes it wrong; four clicks then 05 in the day are still written.
    const pastBudget = (fn: () => void) => {
      const was = replay.budget;
      replay.budget = 0;
      try {
        fn();
      } finally {
        replay.budget = was;
      }
    };
    test("past the replay's budget: 13 in the cleared month, Page Up ignored, Right, 05: still wrong, nothing written", () =>
      pastBudget(() => {
        const c = clock("2026-12-02T08:13:37", new Date(2026, 11, 10, 8, 15));
        c.click();
        c.key("Backspace", "", true);
        c.key("ArrowRight");
        c.key("Backspace", "", true);
        c.key("ArrowLeft");
        c.key("1", "", true);
        c.key("3", "", true);
        c.key("PageUp");
        c.key("ArrowRight");
        c.key("0", "2026-12-01T08:13:37", true);
        c.key("5", "2026-12-05T08:13:37", true);
        expect(c.partial()).toBe(true);
        c.blur();
        expect([c.input.value, c.written]).toEqual(["2026-12-02T08:13:37", []]);
      }));
    test("past the replay's budget: 1 in the month, four clicks while the day is blank, 05: written as January 5", () =>
      pastBudget(() => {
        const c = clock("2026-12-02T08:15:37", new Date(2026, 11, 10, 8, 15));
        c.click();
        c.key("Backspace", "", true);
        c.key("ArrowRight");
        c.key("Backspace", "", true);
        c.key("ArrowLeft");
        c.key("1", "", true);
        for (let i = 0; i < 4; i++) {
          c.click();
          c.key("Escape");
        }
        c.key("0", "2026-01-01T08:15:37", true);
        c.key("5", "2026-01-05T08:15:37", true);
        expect(c.partial()).toBe(false);
        c.blur();
        expect(c.written).toEqual(["2026-01-05T08:15:37"]);
      }));
    // Review r19: the month and day cleared, 2 in the month, a click while the day is blank, 0 (a lone 0 shown
    // as 01: the day is wrong). Right five times to AM/PM and 1, which AM/PM ignores: nothing changes, and
    // the day showing 1 isn't told to be right by it, whether every way was worked out or the replay ran past
    // its budget (the keys after it start a trail of their own). Chromium shows the 01 only once Right leaves
    // the day, in an input event while Right is down: typing, not a calendar choice.
    test("a lone 0 in the day after a click, shown as 01 when Right leaves it: the day wrong, nothing written", () => {
      const c = clock("2026-12-02T08:15:37", new Date(2026, 11, 10, 8, 15));
      c.click();
      c.key("Backspace", "", true);
      c.key("ArrowRight");
      c.key("Backspace", "", true);
      c.key("ArrowLeft");
      c.key("2", "", true);
      c.click();
      c.key("0");
      c.key("ArrowRight", "2026-02-01T08:15:37", true);
      expect([c.partial(), c.written]).toEqual([true, []]);
      for (let i = 0; i < 4; i++) c.key("ArrowRight");
      c.key("1");
      c.blur();
      expect([c.input.value, c.written]).toEqual(["2026-12-02T08:15:37", []]);
    });
    for (const past of [false, true])
      test(`${past ? "past the replay's budget: " : ""}a lone 0 in the day after a click, Right to AM/PM, 1 ignored there: the day still wrong, nothing written`, () =>
        (past ? pastBudget : (fn: () => void) => fn())(() => {
          const c = clock("2026-12-02T08:15:37", new Date(2026, 11, 10, 8, 15));
          c.click();
          c.key("Backspace", "", true);
          c.key("ArrowRight");
          c.key("Backspace", "", true);
          c.key("ArrowLeft");
          c.key("2", "", true);
          c.click();
          c.key("0", "2026-02-01T08:15:37", true);
          for (let i = 0; i < 5; i++) c.key("ArrowRight");
          c.key("1");
          expect(c.partial()).toBe(true);
          c.blur();
          expect([c.input.value, c.written]).toEqual(["2026-12-02T08:15:37", []]);
        }));
    // Review r20: the same lone 0 in the day, then a click 1px inside the day's left edge (on the day natively;
    // Grove doesn't place it, so the field may be on the month or the day), Escape and 1 in the day: nothing
    // changes, and the day, the one of those showing 1, is the one typed in. February 1 is written, and so
    // it is after the 1 on AM/PM first (that one still sets nothing). Review r21: with Right five times
    // before the 1 (the field may be on the seconds or AM/PM), or the click at AM/PM's left edge (the seconds
    // or AM/PM), or a click not measured (anywhere), the 1 may be AM/PM's: the day stays wrong, nothing written.
    const lone0 = (c: ReturnType<typeof clock>) => {
      c.click();
      c.key("Backspace", "", true);
      c.key("ArrowRight");
      c.key("Backspace", "", true);
      c.key("ArrowLeft");
      c.key("2", "", true);
      c.click();
      c.key("0", "2026-02-01T08:15:37", true);
    };
    for (const [past, ampm, at, rights] of [
      [false, false, "day", 0],
      [true, false, "day", 0],
      [false, true, "day", 0],
      [false, false, "day", 5],
      [true, false, "day", 5],
      [false, false, "dayPeriod", 0],
      [false, false, "", 0],
    ] as const) {
      const fixed = at === "day" && !rights;
      test(`${past ? "past the replay's budget: " : ""}a lone 0 in the day after a click${ampm ? ", Right to AM/PM, 1 ignored there" : ""}, then a click ${at ? `at the ${at === "day" ? "day's" : "AM/PM's"} left edge` : "not measured"}, Escape${rights ? ", Right five times" : ""} and 1: ${fixed ? "written as February 1" : "the day still wrong, nothing written"}`, () =>
        (past ? pastBudget : (fn: () => void) => fn())(() =>
          measured(() => {
            const c = clock("2026-12-02T08:15:37", new Date(2026, 11, 10, 8, 15), "");
            lone0(c);
            if (ampm) {
              for (let i = 0; i < 5; i++) c.key("ArrowRight");
              c.key("1");
            }
            c.click(at ? c.span(at).left + 1 : undefined);
            expect(c.partial()).toBe(true);
            c.key("Escape");
            for (let i = 0; i < rights; i++) c.key("ArrowRight");
            c.key("1");
            // Placed at its keyup (no input event came: it changed nothing), so the field shows at once whether it is whole.
            expect(c.partial()).toBe(!fixed);
            c.blur();
            expect([c.input.value, c.written]).toEqual(fixed ? ["2026-02-01T08:15:37", ["2026-02-01T08:15:37"]] : ["2026-12-02T08:15:37", []]);
          }),
        ));
    }
    // Review r22: Tab into a datetime showing February 10 from the control before it, then 2032026: the field
    // is on the month, and the 2 it already shows (no input event) is the month's, so Grove takes the 0 at
    // the day: February 3. From the control after it (Shift+Tab) the part isn't followed.
    test("Tab into the field, then 2032026 over February 10: written as February 3", () => {
      const c = clock("2026-02-10T08:15:37", new Date(2026, 11, 10, 8, 15));
      c.focus("before");
      c.key("2");
      for (const k of "032026") c.key(k);
      c.blur();
      expect(c.written).toEqual(["2026-02-03T08:15:37"]);
    });
    // Review r23: a read-only field (a Bases file timestamp) takes no keys, and neither does Grove: a click
    // well inside the month and 2032026 over February 10 leave it as it is, nothing written.
    test("a read-only field: a click on the month and 2032026 change nothing", () =>
      measured(() => {
        const c = clock("2026-02-10T08:15:37", new Date(2026, 11, 10, 8, 15), "");
        (c.input as { readOnly?: boolean }).readOnly = true;
        c.click(c.span("month").left + 8);
        for (const k of "2032026") c.key(k);
        expect([c.input.value, c.partial()]).toEqual(["2026-02-10T08:15:37", false]);
        c.blur();
        expect([c.input.value, c.written]).toEqual(["2026-02-10T08:15:37", []]);
      }));
    // Past the keys a trail keeps (set to ten here): which way they went isn't worked out, so every part is
    // wrong and leaving goes back.
    test("a trail longer than the keys kept: every part wrong, nothing written", () => {
      const was = replay.keys;
      replay.keys = 10;
      try {
        const c = clock("2026-12-02T08:15:37", new Date(2026, 11, 10, 8, 15));
        c.key("Backspace", "", true);
        for (let i = 0; i < 6; i++) {
          c.click();
          c.key("Escape");
        }
        c.click();
        c.key("Escape");
        for (const shows of ["0002", "0020", "0202", "2027"]) c.key(shows.slice(-1), `${shows}-12-02T08:15:37`, true);
        expect(c.partial()).toBe(true);
        c.blur();
        expect([c.input.value, c.written]).toEqual(["2026-12-02T08:15:37", []]);
      } finally {
        replay.keys = was;
      }
    });
    test("a full month, Right (the field may have moved on by itself), the day cleared, 05: written", () => {
      const c = clock("2026-12-02T08:15:37", new Date(2026, 11, 10, 8, 15));
      c.click();
      c.key("1", "2026-01-02T08:15:37", true);
      c.key("1", "2026-11-02T08:15:37", true);
      c.key("ArrowRight");
      c.key("Backspace", "", true);
      c.key("0", "2026-11-01T08:15:37", true);
      c.key("5", "2026-11-05T08:15:37", true);
      expect(c.partial()).toBe(false);
      c.blur();
      expect(c.written).toEqual(["2026-11-05T08:15:37"]);
    });
  });

  describe("a full part typed while the field has no value (Chromium moves on to the next part)", () => {
    // December 5: 1 in the day (the field is on the day), Right, the year cleared, Left, 05 in the day.
    // The field has no value to take over, and Chromium moves on to the year.
    const typedOn = () => {
      const f = field("2026-12-05", "chromium");
      f.click(1);
      f.type("1");
      f.keys(["ArrowRight", "Backspace", "ArrowLeft"]);
      f.type("05");
      expect(f.input.value).toBe("");
      return f;
    };
    test("2 then, in the year: a short year, greyed, and leaving goes back", () => {
      const f = typedOn();
      f.type("2");
      expect([f.input.value, f.partial()]).toEqual(["0002-12-05", true]);
      f.blur();
      expect([f.input.value, f.written]).toEqual(["2026-12-05", []]);
    });
    test("2027 then: written once, on leaving", () => {
      const f = typedOn();
      f.type("2027");
      expect([f.input.value, f.partial(), f.written]).toEqual(["2027-12-05", false, []]);
      f.blur();
      expect(f.written).toEqual(["2027-12-05"]);
    });
  });

  describe("AM/PM left wrong by a handoff stays wrong through a new draft", () => {
    // The AM/PM-blank handoff of the tests above; then the field types the hour (1, then 10) and Grove
    // takes the minutes, a new draft over the AM the field shows.
    const drafted = () => {
      const c = clock("", new Date(2026, 11, 10, 8, 15));
      c.type("110320260945");
      c.down("PageUp", { code: "PageUp" });
      c.send("2026-12-03T09:45");
      c.up("PageUp", { code: "PageUp" });
      c.key("1", "2026-12-03T01:45", true);
      c.key("0", "2026-12-03T10:45", true);
      c.type("3");
      expect([c.input.value, c.partial()]).toEqual(["2026-12-03T10:03", true]);
      return c;
    };
    test("a second handoff (the day stepped in the field) keeps AM/PM wrong: leaving goes back", () => {
      const c = drafted();
      c.type("0");
      c.down("PageUp", { code: "PageUp" });
      c.send("2026-12-04T10:30");
      c.up("PageUp", { code: "PageUp" });
      expect(c.partial()).toBe(true);
      c.blur();
      expect([c.input.value, c.written]).toEqual(["", []]);
    });
    test("a click goes on at AM/PM, and p there sets it", () => {
      const c = drafted();
      c.click();
      c.type("p");
      expect(c.partial()).toBe(false);
      c.blur();
      expect(c.written).toEqual(["2026-12-03T22:03"]);
    });
  });

  test("one key's input and keyup don't use up another key still down: its input later is typing", () => {
    // On the minutes, 4 and Up down; Up's input and change (16), Up let go, then 4's input and change, then
    // 4 let go. Typing: written on leaving.
    const c = clock("2026-12-02T08:15:37", new Date(2026, 11, 10, 8, 15));
    for (let i = 0; i < 4; i++) c.key("ArrowRight");
    c.down("4", { code: "Digit4" });
    c.down("ArrowUp", { code: "ArrowUp" });
    c.send("2026-12-02T08:16:37");
    c.up("ArrowUp", { code: "ArrowUp" });
    c.send("2026-12-02T08:04:37");
    c.up("4", { code: "Digit4" });
    expect(c.written).toEqual([]);
    c.blur();
    expect(c.written).toEqual(["2026-12-02T08:04:37"]);
    // After 13 in the month: nothing written, and leaving keeps the date.
    const d = clock("2026-12-02T08:15:37", new Date(2026, 11, 10, 8, 15));
    d.key("1", "2026-01-02T08:15:37", true);
    d.key("3", "2026-12-02T08:15:37", true);
    for (let i = 0; i < 4; i++) d.key("ArrowRight");
    d.down("4", { code: "Digit4" });
    d.down("ArrowUp", { code: "ArrowUp" });
    d.send("2026-12-02T08:16:37");
    d.up("ArrowUp", { code: "ArrowUp" });
    d.send("2026-12-02T08:04:37");
    expect(d.written).toEqual([]);
    d.up("4", { code: "Digit4" });
    d.blur();
    expect([d.input.value, d.written]).toEqual(["2026-12-02T08:15:37", []]);
    // A key held (repeats) is one mark: one keyup ends it, and a choice after it is written at once.
    const e = clock("2026-12-02T08:15:37", new Date(2026, 11, 10, 8, 15));
    for (let i = 0; i < 3; i++) e.down("ArrowUp", { code: "ArrowUp", repeat: i > 0 });
    e.up("ArrowUp", { code: "ArrowUp" });
    e.send("2026-12-15T08:15:37");
    expect(e.written).toEqual(["2026-12-15T08:15:37"]);
  });

  test("a key's mark ends at the keyup with its code, whatever text the key then has", () => {
    // p down, Shift down, then p up reads "P": the same key. A choice after it is written at once.
    const c = clock("2026-12-02T08:15:37", new Date(2026, 11, 10, 8, 15));
    c.down("p", { code: "KeyP" });
    c.down("Shift", { code: "ShiftLeft", shiftKey: true });
    c.up("P", { code: "KeyP", shiftKey: true });
    c.up("Shift", { code: "ShiftLeft" });
    c.send("2026-12-15T08:15:37");
    expect(c.written).toEqual(["2026-12-15T08:15:37"]);
    // A keyup with p's text but another code is another key's: p's mark stays, and the input is typing.
    const d = clock("2026-12-02T08:15:37", new Date(2026, 11, 10, 8, 15));
    d.down("p", { code: "KeyP" });
    d.up("p", { code: "Numpad1" });
    d.send("2026-12-15T08:15:37");
    expect(d.written).toEqual([]);
  });

  test("a letter the field takes for AM or PM is typing: written on leaving, and a part typed wrong before it still keeps the date", () => {
    // Six Rights to AM/PM; p over an AM time. Chromium sends input and change with it.
    const c = clock("2026-12-02T08:15:37", new Date(2026, 11, 10, 8, 15));
    for (let i = 0; i < 6; i++) c.key("ArrowRight");
    c.key("p", "2026-12-02T20:15:37", true);
    expect(c.written).toEqual([]);
    c.blur();
    expect(c.written).toEqual(["2026-12-02T20:15:37"]);
    // 13 in the month (the field shows 12), then over to AM/PM and p: leaving keeps the date.
    const d = clock("2026-12-02T08:15:37", new Date(2026, 11, 10, 8, 15));
    d.key("1", "2026-01-02T08:15:37", true);
    d.key("3", "2026-12-02T08:15:37", true);
    for (let i = 0; i < 6; i++) d.key("ArrowRight");
    d.key("p", "2026-12-02T20:15:37", true);
    expect(d.written).toEqual([]);
    d.blur();
    expect([d.input.value, d.written]).toEqual(["2026-12-02T08:15:37", []]);
  });

  test("a key that changed nothing leaves no typing expected after its keyup: a calendar choice then is written", () => {
    // Up the field took without a change (no input event), then a click on the 15th.
    const f = field("2026-12-02", "webkitgtk");
    f.press({ key: "ArrowUp" });
    f.pick("2026-12-15");
    expect(f.written).toEqual(["2026-12-15"]);
  });

  test("a digit after a last part filled early by one digit is its (24-hour seconds 69); a year starts over", () => {
    const c = clock("", new Date(2026, 11, 10, 8, 15), "en-GB");
    c.type("03/11/2026 21:45:69");
    c.blur();
    expect([c.input.value, c.written]).toEqual(["", []]);
    const d = clock("", new Date(2026, 11, 10, 8, 15), "en-GB");
    d.type("03/11/2026 21:45:30");
    d.blur();
    expect(d.written).toEqual(["2026-11-03T21:45:30"]);
    // A fifth year digit starts the year over: one digit is a year still unfinished.
    const f = field("", "webkitgtk");
    f.type("110320267");
    f.blur();
    expect([f.input.value, f.written]).toEqual(["", []]);
  });

  for (const engine of ["webkitgtk", "chromium"] as const)
    test(`an edit cancelled after a saved one goes back to the saved date, and leaving writes nothing more (${engine}, S1208 RY int7)`, () => {
      const edits: [string, (f: ReturnType<typeof field>) => void][] = [
        ["nothing typed", () => {}],
        ["a day typed", (f) => (f.click(1), f.type("19"))],
        ["one digit, its key still down", (f) => (f.click(1), f.hold("1"))],
        ["a month that doesn't fit", (f) => (f.click(0), f.type("13"))],
        ["half a date, typed on from the month", (f) => (f.click(0), f.type("110"))],
        ["a part cleared", (f) => (f.click(1), f.press({ key: "Backspace" }))],
      ];
      for (const [name, edit] of edits) {
        const f = field("2026-12-17", engine);
        f.click(1);
        f.type("18");
        f.blur();
        edit(f);
        f.cancel();
        expect([name, f.input.value, f.partial()]).toEqual([name, "2026-12-18", false]);
        f.blur();
        expect([name, f.input.value, f.written]).toEqual([name, "2026-12-18", ["2026-12-18"]]);
        // The field takes the next edit as usual.
        f.click(1);
        f.type("20");
        f.blur();
        expect([name, f.written]).toEqual([name, ["2026-12-18", "2026-12-20"]]);
      }
    });

  test("keys with Ctrl, Enter and Escape are left to the field, even while it fills the parts", () => {
    const f = field("2026-12-02", "webkitgtk");
    f.type("110");
    expect(["Enter", "Escape"].map((key) => f.press({ key }))).toEqual([false, false]);
    expect(f.press({ key: "5", ctrlKey: true })).toBe(false);
  });
});
