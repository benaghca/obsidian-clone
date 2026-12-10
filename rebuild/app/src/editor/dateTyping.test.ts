import { describe, expect, test } from "vitest";
import { full, partOrder, typeDates } from "./dateTyping";

type Listener = (e: never) => void;
const ORDER = ["month", "day", "year"] as const;
// The native field's own limits, written out here rather than taken from the module.
const WIDTH = { month: 2, day: 2, year: 4 };
const MOST = { month: 12, day: 31, year: 9999 };

/**
 * A native en-US date field, as each engine types into it: WebKitGTK rolls every digit into the part
 * it is on; Chromium moves on once the part is full. Arrows and Tab move the part, and so does "/"
 * after a digit. An empty field holds no value until every part is set. `quiet`: no input event when
 * a digit changes nothing. Change events as each engine sends them: WebKitGTK when the field is left,
 * Chromium after each digit that changes the value.
 */
function field(value: string, engine: "webkitgtk" | "chromium", { quiet = false, today = new Date(2026, 11, 10) } = {}) {
  const listeners: Record<string, Listener[]> = {};
  let part = 0;
  let buffer = "";
  let focused = value;
  const classes = new Set<string>();
  const input = {
    type: "date",
    step: "",
    lang: "en-US",
    value,
    validity: { valid: true },
    classList: { toggle: (c: string, on: boolean) => (on ? classes.add(c) : classes.delete(c)), remove: (c: string) => classes.delete(c) },
    addEventListener: (type: string, fn: Listener) => (listeners[type] ??= []).push(fn),
  };
  const fire = (type: string, e: object = {}) => listeners[type]?.forEach((fn) => fn(e as never));
  const written: string[] = [];
  typeDates(input as unknown as HTMLInputElement, () => written.push(input.value), () => today);
  const filled = (kind: (typeof ORDER)[number]) => buffer.length >= WIDTH[kind] || +buffer * 10 > MOST[kind];
  const native = (key: string) => {
    const kind = ORDER[part];
    if (/^\d$/.test(key)) {
      if (!input.value) return;
      const [y, m, d] = input.value.split("-");
      const parts: Record<string, string> = { year: y, month: m, day: d };
      buffer = buffer && filled(kind) ? key : buffer + key;
      parts[kind] = String(Math.max(1, Math.min(+buffer, MOST[kind]))).padStart(WIDTH[kind], "0");
      const next = `${parts.year}-${parts.month}-${parts.day}`;
      const same = next === input.value;
      input.value = next;
      if (!(quiet && same)) fire("input");
      if (engine === "chromium" && !same) fire("change");
      if (engine === "chromium" && filled(kind) && part < 2) {
        part++;
        buffer = "";
      }
    } else if (key === "ArrowRight" || key === "Tab" || (key === "/" && buffer)) {
      part = Math.min(part + 1, 2);
      buffer = "";
    }
  };
  const press = (e: object) => {
    let prevented = false;
    fire("keydown", { shiftKey: false, ...e, preventDefault: () => (prevented = true) });
    if (!prevented) native((e as { key: string }).key);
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
    /** A date chosen in the calendar. */
    pick: (date: string) => {
      input.value = date;
      fire("change");
    },
  };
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
      // Chromium writes each part as it fills (November 2 first); WebKitGTK only when left.
      expect(f.written).toEqual(engine === "webkitgtk" ? ["2026-11-03"] : ["2026-01-02", "2026-11-02", "2026-11-03"]);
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
    const f = field("2026-12-02", "webkitgtk");
    f.type("1103");
    f.click(2);
    expect(f.written).toEqual(["2026-11-03"]);
    f.type("2030");
    expect(f.input.value).toBe("2030-11-03");
    const g = field("", "webkitgtk");
    g.type("11");
    g.click(2);
    g.type("03");
    expect([g.input.value, g.partial()]).toEqual(["2026-11-03", true]);
  });

  test("a datetime takes its time parts and AM or PM; a colon after an hour that moved on doesn't skip the minutes", () => {
    const listeners: Record<string, Listener[]> = {};
    const input = {
      type: "datetime-local",
      step: "1",
      lang: "en-US",
      value: "",
      validity: { valid: true },
      classList: { toggle: () => {}, remove: () => {} },
      addEventListener: (t: string, fn: Listener) => (listeners[t] ??= []).push(fn),
    };
    const written: string[] = [];
    typeDates(input as unknown as HTMLInputElement, () => written.push(input.value), () => new Date(2026, 11, 10, 8, 15));
    for (const key of "11032026 09:45:00p") listeners.keydown.forEach((fn) => fn({ key, shiftKey: false, preventDefault: () => {} } as never));
    listeners.blur.forEach((fn) => fn({} as never));
    expect(written).toEqual(["2026-11-03T21:45"]);
  });

  test("an empty datetime takes a time to the minute: seconds may be left out", () => {
    const listeners: Record<string, Listener[]> = {};
    const input = {
      type: "datetime-local",
      step: "1",
      lang: "en-US",
      value: "",
      validity: { valid: true },
      classList: { toggle: () => {}, remove: () => {} },
      addEventListener: (t: string, fn: Listener) => (listeners[t] ??= []).push(fn),
    };
    const written: string[] = [];
    typeDates(input as unknown as HTMLInputElement, () => written.push(input.value), () => new Date(2026, 11, 10, 8, 15, 30));
    for (const key of "11/03/2026 09:45P") listeners.keydown.forEach((fn) => fn({ key, shiftKey: false, preventDefault: () => {} } as never));
    listeners.blur.forEach((fn) => fn({} as never));
    expect(written).toEqual(["2026-11-03T21:45"]);
  });

  test("keys with Ctrl, Enter and Escape are left to the field, even while it fills the parts", () => {
    const f = field("2026-12-02", "webkitgtk");
    f.type("110");
    expect(["Enter", "Escape"].map((key) => f.press({ key }))).toEqual([false, false]);
    expect(f.press({ key: "5", ctrlKey: true })).toBe(false);
  });
});
