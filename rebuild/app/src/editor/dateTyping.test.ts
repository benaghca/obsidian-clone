import { describe, expect, test } from "vitest";
import { full, partOrder, typeDates } from "./dateTyping";

type Listener = (e: never) => void;
const ORDER = ["month", "day", "year"] as const;

/**
 * A native date field, as each engine types into it: WebKitGTK rolls every digit into the part it
 * is on; Chromium moves on once the part is full. Arrow keys and Tab move the part.
 */
function field(value: string, engine: "webkitgtk" | "chromium", start = 0) {
  const listeners: Record<string, Listener[]> = {};
  let part = start;
  let buffer = "";
  const input = {
    type: "date",
    step: "",
    lang: "en-US",
    value,
    addEventListener: (type: string, fn: Listener) => (listeners[type] ??= []).push(fn),
  };
  const fire = (type: string, e: object = {}) => listeners[type]?.forEach((fn) => fn(e as never));
  let commits = 0;
  let left = 0;
  typeDates(input as unknown as HTMLInputElement, () => commits++, () => left++, () => new Date(2026, 11, 10));
  const native = (key: string) => {
    const [y, m, d] = input.value.split("-");
    const parts: Record<string, string> = { year: y, month: m, day: d };
    const kind = ORDER[part];
    if (/^\d$/.test(key)) {
      if (!input.value) return; // an empty field holds no value until every part is set
      const width = kind === "year" ? 4 : 2;
      buffer = full(kind, buffer, false) ? key : buffer + key;
      const most = kind === "year" ? 9999 : kind === "month" ? 12 : 31;
      parts[kind] = String(Math.max(1, Math.min(+buffer, most))).padStart(width, "0");
      input.value = `${parts.year}-${parts.month}-${parts.day}`;
      fire("input");
      if (engine === "chromium" && full(kind, buffer, false) && part < 2) {
        part++;
        buffer = "";
      }
    } else if (key === "ArrowRight" || key === "Tab") {
      part = Math.min(part + 1, 2);
      buffer = "";
    }
  };
  const type = (keys: string[]) => {
    for (const key of keys) {
      let prevented = false;
      fire("keydown", { key, shiftKey: false, preventDefault: () => (prevented = true) });
      if (!prevented) native(key);
    }
  };
  return {
    input,
    /** One keydown; whether it was taken. */
    press: (e: object) => {
      let prevented = false;
      fire("keydown", { shiftKey: false, ...e, preventDefault: () => (prevented = true) });
      return prevented;
    },
    type: (text: string) => type([...text]),
    keys: type,
    click: (at: number) => {
      part = at;
      buffer = "";
      fire("mousedown");
    },
    blur: () => fire("blur"),
    get commits() {
      return commits;
    },
    get left() {
      return left;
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
  });

  for (const engine of ["webkitgtk", "chromium"] as const) {
    test(`${engine}: 11032026 over a date is 2026-11-03, written when the field is left`, () => {
      const f = field("2026-12-02", engine);
      f.type("11032026");
      expect(f.input.value).toBe("2026-11-03");
      f.blur();
      expect(f.commits).toBe(1);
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
  }

  test("an empty field starts at its first part, over today", () => {
    const f = field("", "webkitgtk");
    f.type("11");
    expect(f.input.value).toBe("2026-11-10");
    f.type("032026");
    expect(f.input.value).toBe("2026-11-03");
    f.blur();
    expect(f.commits).toBe(1);
  });

  test("once it fills the parts itself, arrows, separators, Up and Backspace act on its part", () => {
    const f = field("2026-12-02", "webkitgtk");
    f.type("11032027");
    expect(f.input.value).toBe("2027-11-03");
    f.keys(["ArrowLeft", "ArrowUp"]);
    expect(f.input.value).toBe("2027-11-04");
    f.keys(["ArrowLeft", "Backspace", "0", "1"]);
    expect(f.input.value).toBe("2027-01-04");
    f.keys(["/", "ArrowDown"]);
    expect(f.input.value).toBe("2026-01-04");
    f.keys(["Tab"]);
    expect(f.left).toBe(1);
  });

  test("Backspace then a digit, before it fills parts itself, is the field's own: the other parts stay", () => {
    const f = field("2026-12-02", "webkitgtk");
    f.keys(["Backspace"]);
    f.input.value = ""; // the field holds no value while a part is blank
    f.type("4");
    expect(f.press({ key: "1" })).toBe(false);
  });

  test("a day past the month's end is the month's last day", () => {
    const f = field("2026-12-02", "webkitgtk");
    f.type("1131");
    expect(f.input.value).toBe("2026-11-30");
  });

  test("a click starts over: the field moves itself again from the part clicked", () => {
    const f = field("2026-12-02", "webkitgtk");
    f.type("1103");
    f.click(2);
    f.type("2030");
    expect(f.input.value).toBe("2030-11-03");
  });

  test("a datetime takes its time parts and AM or PM", () => {
    const listeners: Record<string, Listener[]> = {};
    const input = { type: "datetime-local", step: "1", lang: "en-US", value: "", addEventListener: (t: string, fn: Listener) => (listeners[t] ??= []).push(fn) };
    typeDates(input as unknown as HTMLInputElement, () => {}, () => {}, () => new Date(2026, 11, 10, 8, 15));
    for (const key of "11032026094500p") listeners.keydown.forEach((fn) => fn({ key, preventDefault: () => {} } as never));
    expect(input.value).toBe("2026-11-03T21:45");
  });

  test("keys with Ctrl, Enter and Escape are left to the field, even while it fills the parts", () => {
    const f = field("2026-12-02", "webkitgtk");
    f.type("11");
    expect(["Enter", "Escape"].map((key) => f.press({ key }))).toEqual([false, false]);
    expect(f.press({ key: "5", ctrlKey: true })).toBe(false);
    expect(f.input.value).toBe("2026-11-02");
  });
});
