import { afterEach, expect, test, vi } from "vitest";
import { type Clock, adjacentDailyNote, dailyNoteClash, dailyNoteList, dailyNotePath, dateNamePattern, existingDailyNote, fillTemplate, formatDate } from "./dateFormat";

afterEach(() => void vi.unstubAllEnvs());

const d = new Date(2026, 9, 3, 14, 5, 9); // Saturday 3 October 2026, 14:05:09

test("Moment-style tokens, as Obsidian's daily notes and templates use them", () => {
  expect(formatDate(d, "YYYY-MM-DD")).toBe("2026-10-03");
  expect(formatDate(d, "HH:mm")).toBe("14:05");
  expect(formatDate(d, "dddd, MMMM Do YYYY")).toBe("Saturday, October 3rd 2026");
  expect(formatDate(d, "ddd D MMM YY h:mm A")).toBe("Sat 3 Oct 26 2:05 PM");
  expect(formatDate(d, "[Week] W [of] YYYY")).toBe("Week 40 of 2026");
  expect(formatDate(d, "YYYY/MM/YYYY-MM-DD")).toBe("2026/10/2026-10-03");
});

test("daily note names are recognised and ordered by their format", () => {
  const iso = dateNamePattern("YYYY-MM-DD");
  expect(iso.parse("Meeting 2026-10-03")).toBeNull();
  expect(iso.parse("2026-10-03")).toBe(new Date(2026, 9, 3).getTime());
  const long = dateNamePattern("dddd, MMMM Do YYYY");
  expect(long.parse(formatDate(d, "dddd, MMMM Do YYYY"))).toBe(new Date(2026, 9, 3).getTime());
  expect(long.parse("Saturday, October 3rd")).toBeNull();
  const nested = dateNamePattern("YYYY/MM/YYYY-MM-DD");
  expect(nested.parse("2026/10/2026-10-03")).toBe(new Date(2026, 9, 3).getTime());
});

test("impossible daily note dates are rejected instead of rolling forward", () => {
  const iso = dateNamePattern("YYYY-MM-DD");
  expect(iso.parse("2026-02-29")).toBeNull();
  expect(iso.parse("2026-03-01")).toBe(new Date(2026, 2, 1).getTime());
  expect(iso.parse("2026-13-40")).toBeNull();
  expect(iso.parse("2026-00-10")).toBeNull();
  expect(iso.parse("2026-04-31")).toBeNull();
  expect(iso.parse("2024-02-29")).toBe(new Date(2024, 1, 29).getTime());
  expect(iso.parse("1900-02-29")).toBeNull();
  expect(iso.parse("2000-02-29")).toBe(new Date(2000, 1, 29).getTime());
  const written = dateNamePattern("MMMM D YYYY");
  expect(written.parse("February 29 2026")).toBeNull();
  expect(written.parse("February 29 2024")).toBe(new Date(2024, 1, 29).getTime());
  expect(dateNamePattern("YYYYMMDD").parse("20260229")).toBeNull();
  expect(dateNamePattern("YYYYMMDD").parse("20240229")).toBe(new Date(2024, 1, 29).getTime());
});

test("templates fill in title, date and time, with one-off formats", () => {
  const out = fillTemplate("# {{title}}\n{{date}} {{time}} {{date:dddd}} {{ time:HH }} {{other}}", "Plan", d, "YYYY-MM-DD", "HH:mm");
  expect(out).toBe("# Plan\n2026-10-03 14:05 Saturday 14 {{other}}");
});

test("week-years around New Year: GGGG with ISO weeks, gggg with Sunday-first weeks", () => {
  const at = (y: number, m: number, day: number) => new Date(y, m - 1, day);
  const iso = "GGGG-[W]WW";
  const local = "gggg-[w]ww";
  // Thursday 31 December 2026: ISO week 53 of 2026; its Sunday-first week holds 1 January, so week 1 of 2027.
  expect(formatDate(at(2026, 12, 31), iso)).toBe("2026-W53");
  expect(formatDate(at(2026, 12, 31), local)).toBe("2027-w01");
  // Friday 1 January 2027 is still in ISO 2026.
  expect(formatDate(at(2027, 1, 1), iso)).toBe("2026-W53");
  expect(formatDate(at(2027, 1, 1), `${local} YYYY`)).toBe("2027-w01 2027");
  expect(formatDate(at(2027, 1, 3), iso)).toBe("2026-W53");
  expect(formatDate(at(2027, 1, 3), local)).toBe("2027-w02");
  expect(formatDate(at(2027, 1, 4), iso)).toBe("2027-W01");
  // Monday 30 December 2024 is ISO week 1 of 2025.
  expect(formatDate(at(2024, 12, 30), `${iso} YYYY`)).toBe("2025-W01 2024");
  expect(formatDate(at(2024, 12, 28), local)).toBe("2024-w52");
  expect(formatDate(at(2024, 12, 29), local)).toBe("2025-w01");
  // Saturday 1 January 2022: ISO week 52 of 2021, Sunday-first week 1 of 2022; Sunday 2 January starts week 2.
  expect(formatDate(at(2022, 1, 1), iso)).toBe("2021-W52");
  expect(formatDate(at(2022, 1, 1), local)).toBe("2022-w01");
  expect(formatDate(at(2022, 1, 2), local)).toBe("2022-w02");
  expect(formatDate(at(2020, 12, 27), "gg w GG W")).toBe("21 1 20 52");
  expect(formatDate(at(2021, 1, 1), iso)).toBe("2020-W53");
  // Every day of 2020-2028: the ISO year is the calendar year except within three days of New Year.
  for (let t = at(2020, 1, 1); t.getFullYear() < 2029; t = new Date(t.getFullYear(), t.getMonth(), t.getDate() + 1)) {
    const [g, w] = formatDate(t, "GGGG W").split(" ").map(Number);
    const near = (t.getMonth() === 0 && t.getDate() <= 3) || (t.getMonth() === 11 && t.getDate() >= 29);
    if (!near) expect(g).toBe(t.getFullYear());
    expect(Math.abs(g - t.getFullYear())).toBeLessThanOrEqual(1);
    expect(w).toBeGreaterThanOrEqual(1);
    expect(w).toBeLessThanOrEqual(53);
    const thursday = new Date(t.getFullYear(), t.getMonth(), t.getDate() - ((t.getDay() + 6) % 7) + 3);
    expect(g).toBe(thursday.getFullYear());
  }
});

test("a name is a day's only when every date part in it agrees", () => {
  const nested = dateNamePattern("YYYY/MM/YYYY-MM-DD");
  expect(nested.parse("2026/09/2026-10-03")).toBeNull();
  expect(nested.parse("2025/10/2026-10-03")).toBeNull();
  const named = dateNamePattern("dddd YYYY-MM-DD");
  expect(named.parse("Saturday 2026-10-03")).toBe(new Date(2026, 9, 3).getTime());
  expect(named.parse("Monday 2026-10-03")).toBeNull();
  const weekly = dateNamePattern("GGGG/[W]WW/YYYY-MM-DD");
  expect(weekly.parse("2026/W53/2027-01-01")).toBe(new Date(2027, 0, 1).getTime());
  expect(weekly.parse("2027/W53/2027-01-01")).toBeNull();
  expect(weekly.parse("2026/W52/2027-01-01")).toBeNull();
  // A time of day in the format does not have to match the day.
  expect(dateNamePattern("YYYY-MM-DD HHmm").parse("2026-10-03 0915")).toBe(new Date(2026, 9, 3).getTime());
});

test("daily notes in folders from the date format round-trip through their path", () => {
  const daily = { folder: "Journal", format: "YYYY/MM/YYYY-MM-DD" };
  expect(dailyNotePath(new Date(2026, 9, 3, 14), daily)).toBe("Journal/2026/10/2026-10-03.md");
  expect(dailyNotePath(new Date(2026, 9, 3), { folder: "/Journal/", format: "/YYYY//MM/DD/" })).toBe("Journal/2026/10/03.md");
  // An empty escape is not a folder: the note that was written is the note that is read back.
  expect(dailyNotePath(new Date(2026, 9, 3), { folder: "", format: "YYYY/[]/MM-DD" })).toBe("2026/10-03.md");
  expect(dailyNoteList(["2026/10-03.md"], { folder: "", format: "YYYY/[]/MM-DD" }).map((n) => n.time)).toEqual([new Date(2026, 9, 3).getTime()]);
  expect(dailyNotePath(new Date(2026, 9, 3), { folder: "", format: "" })).toBe("2026-10-03.md");
  for (const format of ["YYYY/MM/YYYY-MM-DD", "YYYY/MMMM/Do dddd", "GGGG/[W]WW/YYYY-MM-DD", "gggg/ww/ddd D MMM YYYY", "YYYY//MM/DD"]) {
    const days: Date[] = [];
    for (let t = new Date(2024, 11, 20); t < new Date(2025, 0, 12); t = new Date(t.getFullYear(), t.getMonth(), t.getDate() + 1)) days.push(t);
    const paths = days.map((t) => dailyNotePath(t, { folder: "Journal", format }));
    expect(new Set(paths).size).toBe(days.length);
    const list = dailyNoteList([...paths].reverse(), { folder: "Journal", format });
    expect(list.map((n) => n.time), format).toEqual(days.map((t) => t.getTime()));
    expect(list.map((n) => n.path)).toEqual(paths);
  }
});

test("a leading zero still names the day when the format writes none", () => {
  const oct3 = new Date(2026, 9, 3);
  const sep3 = new Date(2026, 8, 3);
  const jan4 = new Date(2027, 0, 4);
  // Grove keeps writing the short form.
  expect(formatDate(oct3, "YYYY-MM-D")).toBe("2026-10-3");
  expect(formatDate(sep3, "YYYY-M-DD")).toBe("2026-9-03");
  expect(formatDate(jan4, "GGGG-[W]W")).toBe("2027-W1");
  expect(dailyNotePath(oct3, { folder: "Journal", format: "YYYY-MM-D" })).toBe("Journal/2026-10-3.md");
  // Moment accepts "03" for D and "09" for M, and "W01" for W. A vault that already has those names still has that day.
  const day = dateNamePattern("YYYY-MM-D");
  expect(day.parse("2026-10-03")).toBe(oct3.getTime());
  expect(day.parse("2026-10-3")).toBe(oct3.getTime());
  expect(dateNamePattern("YYYY-M-DD").parse("2026-09-03")).toBe(sep3.getTime());
  expect(dateNamePattern("GGGG/[W]W/YYYY-MM-DD").parse("2027/W01/2027-01-04")).toBe(jan4.getTime());
  expect(dateNamePattern("dddd D MMMM YYYY").parse("Saturday 03 October 2026")).toBe(oct3.getTime());
  // A padded and an unpadded repeat of the same month are the same month. A different month is not.
  expect(dateNamePattern("YYYY/M/YYYY-M-D").parse("2026/09/2026-9-03")).toBe(sep3.getTime());
  expect(dateNamePattern("YYYY/M/YYYY-M-D").parse("2026/9/2026-09-03")).toBe(sep3.getTime());
  expect(dateNamePattern("YYYY/M/YYYY-M-D").parse("2026/09/2026-10-03")).toBeNull();
  // DD still wants two digits, and a disagreed folder is still not that day.
  expect(dateNamePattern("YYYY-MM-DD").parse("2026-10-3")).toBeNull();
  expect(dateNamePattern("YYYY/MM/YYYY-MM-DD").parse("2026/09/2026-10-03")).toBeNull();
  expect(dateNamePattern("GGGG/[W]W/YYYY-MM-DD").parse("2027/W02/2027-01-04")).toBeNull();
  const daily = { folder: "", format: "YYYY-MM-D" };
  const list = dailyNoteList(["2026-10-4.md", "2026-10-03.md", "2026-10-30.md"], daily);
  expect(list.map((n) => n.path)).toEqual(["2026-10-03.md", "2026-10-4.md", "2026-10-30.md"]);
  expect(adjacentDailyNote(list, "2026-10-4.md", -1)).toBe("2026-10-03.md");
  // Open today's note finds the padded file and does not need a second, short-named one.
  expect(existingDailyNote(["Journal/2026-10-03.md", "Journal/2026-10-4.md"], new Date(2026, 9, 3, 14, 5), { folder: "Journal", format: "YYYY-MM-D" })).toBe("Journal/2026-10-03.md");
  expect(existingDailyNote(["Journal/2026-10-03.md", "Journal/2026-10-3.md"], oct3, { folder: "Journal", format: "YYYY-MM-D" })).toBe("Journal/2026-10-3.md");
  expect(existingDailyNote(["Journal/2026-10-4.md"], oct3, { folder: "Journal", format: "YYYY-MM-D" })).toBeNull();
});

test("previous and next daily note cross month and year folders", () => {
  const daily = { folder: "Journal", format: "YYYY/MM/YYYY-MM-DD" };
  const paths = [
    "Journal/2027/01/2027-01-01.md",
    "Journal/2026/12/2026-12-31.md",
    "Journal/2026/11/2026-11-30.md",
    "Journal/2026/09/2026-10-03.md", // the wrong month folder: not a daily note
    "Journal/2026/12/Plan.md",
    "Journal/2026-12-15.md", // not in the format's folders
    "Other/2026/12/2026-12-20.md", // not in the daily notes folder
    "Journal/2026/12/2026-12-25.canvas",
  ];
  const list = dailyNoteList(paths, daily);
  expect(list.map((n) => n.path)).toEqual([
    "Journal/2026/11/2026-11-30.md",
    "Journal/2026/12/2026-12-31.md",
    "Journal/2027/01/2027-01-01.md",
  ]);
  expect(adjacentDailyNote(list, "Journal/2026/12/2026-12-31.md", -1)).toBe("Journal/2026/11/2026-11-30.md");
  expect(adjacentDailyNote(list, "Journal/2026/12/2026-12-31.md", 1)).toBe("Journal/2027/01/2027-01-01.md");
  expect(adjacentDailyNote(list, "Journal/2026/11/2026-11-30.md", -1)).toBeNull();
  expect(adjacentDailyNote(list, "Journal/2027/01/2027-01-01.md", 1)).toBeNull();
  expect(adjacentDailyNote(list, "Journal/2026/12/Plan.md", 1)).toBeNull();
  expect(adjacentDailyNote(list, null, 1)).toBeNull();
  // The same notes with no daily notes folder: the format's own folders are enough.
  const top = paths.map((p) => p.replace(/^Journal\//, ""));
  expect(adjacentDailyNote(dailyNoteList(top, { folder: "", format: daily.format }), "2026/12/2026-12-31.md", 1)).toBe("2027/01/2027-01-01.md");
});

test("the rest of Moment's tokens: day of the year, ISO weekday, ordinals, ready-made formats, fractions (S1208 TG)", () => {
  expect(formatDate(d, "YYYY-DDDD DDD DDDo")).toBe("2026-276 276 276th");
  expect(formatDate(new Date(2026, 0, 23), "YYYY-DDDD DDD")).toBe("2026-023 23");
  expect(formatDate(d, "E e d do Mo Qo wo Wo")).toBe("6 6 6 6th 10th 4th 40th 40th");
  expect(formatDate(new Date(2026, 9, 4), "E e")).toBe("7 0");
  expect(formatDate(d, "L | LL | LLL | LLLL")).toBe("10/03/2026 | October 3, 2026 | October 3, 2026 2:05 PM | Saturday, October 3, 2026 2:05 PM");
  expect(formatDate(d, "l | ll | lll | llll | LT | LTS")).toBe("10/3/2026 | Oct 3, 2026 | Oct 3, 2026 2:05 PM | Sat, Oct 3, 2026 2:05 PM | 2:05 PM | 2:05:09 PM");
  expect(formatDate(new Date(2026, 9, 3, 0, 5, 9, 70), "k kk S SS SSS SSSS")).toBe("24 24 0 07 070 0700");
  expect(formatDate(d, "X x")).toBe(`${Math.floor(d.getTime() / 1000)} ${d.getTime()}`);
  expect(formatDate(d, "Z ZZ")).toMatch(/^([+-]\d\d):(\d\d) \1\2$/);
  expect(formatDate(d, "Y yyyy")).toBe("2026 2026");
  expect(formatDate(d, "[LL DDDD] dddd")).toBe("LL DDDD Saturday");
});

test("daily notes named by the day of the year are told apart, and read back", () => {
  const daily = { folder: "Daily", format: "YYYY-DDDD" };
  const jan = new Date(2026, 0, 23), feb = new Date(2026, 1, 23);
  expect(dailyNotePath(jan, daily)).toBe("Daily/2026-023.md");
  // It was "2026-2323" for both, so 23 February opened (and wrote in) January's note.
  expect(existingDailyNote([dailyNotePath(jan, daily)], feb, daily)).toBeNull();
  expect(dailyNoteList(["Daily/2026-054.md", "Daily/2026-023.md", "Daily/2026-366.md", "Daily/2026-000.md"], daily).map((n) => n.time)).toEqual([jan.getTime(), feb.getTime()]);
  for (const format of ["YYYY-MM-DD E", "GGGG-[W]WW-E YYYY-MM-DD", "YYYY Mo Do", "LL", "YYYY-MM-DD HHmmss SSS Z"]) {
    const spec = { folder: "", format };
    expect(existingDailyNote([dailyNotePath(d, spec)], new Date(2026, 9, 3, 9), spec), format).toBe(dailyNotePath(d, spec));
    expect(existingDailyNote([dailyNotePath(d, spec)], new Date(2026, 9, 4), spec), format).toBeNull();
  }
});

test("a time stamp in a daily note's name says which day it is (S1208 TG r1)", () => {
  const feb = new Date(2026, 1, 23, 18, 30, 5, 250), jan = new Date(2026, 0, 1, 9), later = new Date(2026, 1, 23, 23, 59, 59, 999);
  const midnight = (t: Date) => new Date(t.getFullYear(), t.getMonth(), t.getDate()).getTime();
  for (const format of ["YYYY/X", "YYYY/x", "X", "x", "[Day] X", "YYYY-MM-DD X", "x/YYYY/MMMM/Do dddd", "YYYY/MM/X", "YYYY-DDDD-X", "GGGG-[W]WW/X", "YYYYMMDD-HHmmss-x", "X x"]) {
    const daily = { folder: "Daily", format };
    const paths = [jan, feb].map((t) => dailyNotePath(t, daily));
    // Each day finds its own note, at any time of day, and no other day's.
    expect(existingDailyNote([paths[1]], jan, daily), format).toBeNull();
    expect(existingDailyNote([paths[0]], feb, daily), format).toBeNull();
    expect(existingDailyNote(paths, later, daily), format).toBe(paths[1]);
    expect(existingDailyNote(paths, new Date(2026, 0, 1), daily), format).toBe(paths[0]);
    // The calendar's dots, and previous and next.
    const list = dailyNoteList([paths[1], paths[0]], daily);
    expect(list, format).toEqual([{ path: paths[0], time: midnight(jan) }, { path: paths[1], time: midnight(feb) }]);
    expect(adjacentDailyNote(list, paths[0], 1), format).toBe(paths[1]);
    expect(adjacentDailyNote(list, paths[1], -1), format).toBe(paths[0]);
  }
  // Before 1970, and the last moment of a day.
  for (const t of [new Date(1969, 5, 1, 12), later]) expect(dateNamePattern("X").parse(formatDate(t, "X"))).toBe(midnight(t));
  // The rest of the name has to be that day too.
  const x = formatDate(feb, "X");
  expect(dateNamePattern("YYYY/X").parse(`2025/${x}`)).toBeNull();
  expect(dateNamePattern("YYYY-MM-DD X").parse(`2026-02-24 ${x}`)).toBeNull();
  expect(dateNamePattern("YYYY-M-D X").parse(`2026-02-23 ${x}`)).toBe(midnight(feb));
  expect(dateNamePattern("X/x").parse(`${x}/${jan.getTime()}`)).toBeNull();
  expect(dateNamePattern("x").parse("99999999999999999999")).toBeNull();
});

test("a name with a time but no whole date is no day's note: 1 January does not open February's", () => {
  for (const format of ["YYYY HHmm", "YYYY-MM HHmmss", "YYYY [at] LT"]) {
    const daily = { folder: "", format };
    expect(existingDailyNote([dailyNotePath(new Date(2026, 1, 23, 9, 15), daily)], new Date(2026, 1, 1, 8), daily), format).toBeNull();
    expect(existingDailyNote([dailyNotePath(new Date(2026, 1, 23, 9, 15), daily)], new Date(2026, 0, 1, 8), daily), format).toBeNull();
  }
});

test("the day of the year beside a month, a quarter or a day of the month", () => {
  for (const format of ["YYYY/MM/YYYY-DDDD", "YYYY/MMMM/DDD", "YYYY/M/DDDo", "YYYY/[Q]Q/DDDD", "YYYY/DDDD-DD", "YYYY-MM-DD DDDD"]) {
    const daily = { folder: "Daily", format };
    const days = [new Date(2024, 0, 1), new Date(2024, 0, 31), new Date(2024, 1, 29), new Date(2024, 9, 3), new Date(2024, 11, 31), new Date(2025, 1, 23)];
    const paths = days.map((t) => dailyNotePath(t, daily));
    const list = dailyNoteList([...paths].reverse(), daily);
    expect(list, format).toEqual(days.map((t, i) => ({ path: paths[i], time: t.getTime() })));
    days.forEach((t, i) => {
      expect(existingDailyNote(paths, t, daily), format).toBe(paths[i]);
      expect(existingDailyNote(paths.filter((p) => p !== paths[i]), t, daily), format).toBeNull();
      expect(adjacentDailyNote(list, paths[i], 1), format).toBe(paths[i + 1] ?? null);
    });
  }
  // Another month's folder, and a day the year does not have.
  expect(dateNamePattern("YYYY/MM/YYYY-DDDD").parse("2026/03/2026-054")).toBeNull();
  expect(dateNamePattern("YYYY/MM/YYYY-DDDD").parse("2026/01/2026-366")).toBeNull();
  expect(dateNamePattern("YYYY/MM/YYYY-DDDD").parse("2026/12/2026-000")).toBeNull();
});

const midnightOf = (t: Clock) => new Date(t.getFullYear(), t.getMonth(), t.getDate()).getTime();

test("a date and a time written without a gap: each day finds its own note at any time, and no other day's (S1208 TG r2)", () => {
  // 12 January at 12:34 was read as day 121 (1 May), 23:4.
  expect(dailyNotePath(new Date(2026, 0, 12, 12, 34), { folder: "", format: "YYYY-DDDHHmm" })).toBe("2026-121234.md");
  const times = [[0, 0, 0, 0], [1, 2, 3, 4], [9, 5, 9, 70], [12, 34, 56, 789], [21, 10, 11, 100], [23, 59, 59, 999]];
  const days = [[2026, 0, 1], [2026, 0, 12], [2026, 3, 30], [2026, 4, 1], [2026, 9, 3], [2026, 11, 31]];
  for (const format of ["YYYY-DDDHHmm", "XHHmm", "XSSS", "xSSS", "YYYYDDDHHmmss", "YYYY-DDDHHmmssSSS", "YYYY-MM-DHHmm", "YYYY/MM/DkkmmSS", "YYYY-MM-DhhmmA", "DDDYYYYHHmm", "HHmmDDD-YYYY", "HHDo MMM YYYY", "YYYY-DDDSSS", "XHHmmssSSS", "XH", "XHmm", "XHmmss", "HmmX", "YYYY-DDDDHmm", "YYYYMMDDHms", "YYYY-MM-DD[1]Hmm", "XZZ", "YYYY-DDDX", "Xx"]) {
    const daily = { folder: "Daily", format };
    for (const time of times) {
      const at = days.map(([y, m, day]) => new Date(y, m, day, ...(time as [number, number, number, number])));
      const paths = at.map((t) => dailyNotePath(t, daily));
      expect(dailyNoteList([...paths].reverse(), daily), `${format} ${time}`).toEqual(at.map((t, i) => ({ path: paths[i], time: midnightOf(t) })));
      at.forEach((t, i) => {
        const later = new Date(t.getFullYear(), t.getMonth(), t.getDate(), 17, 48, 27, 333);
        expect(existingDailyNote(paths, later, daily), `${format} ${time}`).toBe(paths[i]);
        // Without its own note, no other's stands in for it.
        expect(existingDailyNote(paths.filter((_, j) => j !== i), later, daily), `${format} ${time}`).toBeNull();
        expect(adjacentDailyNote(dailyNoteList(paths, daily), paths[i], 1)).toBe(paths[i + 1] ?? null);
        expect(adjacentDailyNote(dailyNoteList(paths, daily), paths[i], -1)).toBe(paths[i - 1] ?? null);
      });
    }
  }
});

test("a name two days could have written is no day's note; none is ever read as a day that did not write it", () => {
  // 12 January 1:34, or 1 January 21:34.
  expect(dateNamePattern("YYYY-DDDHmm").parse("2026-12134")).toBeNull();
  // 11 January, or 1 November.
  expect(dateNamePattern("YYYY-MD").parse("2026-111")).toBeNull();
  expect(dateNamePattern("YYYY-MD").parse("2026-131")).toBe(new Date(2026, 0, 31).getTime());
  // 5 October writes this; 5 January only with a zero Grove would not write.
  expect(dateNamePattern("YYYYMD").parse("2026105")).toBe(new Date(2026, 9, 5).getTime());
  const formats = ["YYYY-DDDHmm", "YYYY-DDDH", "YYYYMDHHmm", "YYYYMDHm", "YYYY-MMDHm", "YYYYDDDkms", "HDDDYYYY", "YYYY-DDDhmm", "XHms", "Xms", "xs", "YYYY-MDDD", "DMYYYY", "YYYYWMD", "YYYYDDDS", "YYYY-MM-DDdH", "XS", "mXs"];
  for (const format of formats) {
    let read = 0;
    for (let i = 0; i < 400; i++) {
      const t = new Date(2026, 0, 1 + ((i * 37) % 365), (i * 7) % 24, (i * 13) % 60, (i * 29) % 60, (i * 131) % 1000);
      const time = dateNamePattern(format).parse(formatDate(t, format));
      if (time !== null) read++;
      expect(time === null || time === midnightOf(t), `${format} ${formatDate(t, format)}`).toBe(true);
    }
    expect(read, format).toBeGreaterThan(0);
  }
});

test("a time in a daily note's name has the digits its format writes, and is a time of day", () => {
  const parse = (format: string, name: string) => dateNamePattern(format).parse(name);
  const day = new Date(2026, 9, 3).getTime();
  for (const [format, good, bad] of [
    ["YYYY-MM-DD HHmm", ["0915", "2359", "0000"], ["915", "2460", "2400", "99", "09155"]],
    ["YYYY-MM-DD kkmm", ["2400", "0100"], ["0000", "2500"]],
    ["YYYY-MM-DD hhmm A", ["1205 PM", "0105 AM"], ["0005 AM", "1305 PM", "105 AM"]],
    ["YYYY-MM-DD ss", ["09"], ["9", "60"]],
    ["YYYY-MM-DD SSS", ["070"], ["70", "0700"]],
    ["YYYY-MM-DD S", ["7"], ["70"]],
    // One leading zero is still read where the format writes none, as for M and D.
    ["YYYY-MM-DD H.mm", ["9.15", "09.15", "21.15"], ["009.15", "24.15"]],
  ] as [string, string[], string[]][]) {
    for (const time of good) expect(parse(format, `2026-10-03 ${time}`), `${format} ${time}`).toBe(day);
    for (const time of bad) expect(parse(format, `2026-10-03 ${time}`), `${format} ${time}`).toBeNull();
  }
  // Made in another time zone: the stamp's hour is not the one beside it, and the day still is that day.
  const noon = new Date(2026, 9, 3, 12);
  expect(parse("YYYY-MM-DD HHmm X", `2026-10-03 0915 ${formatDate(noon, "X")}`)).toBe(day);
});

test("a path that another day has too is told from one that is free, and from one that days share on purpose (S1208 TG r3)", () => {
  const clash = (format: string, date: Date, there = false) => {
    const daily = { folder: "Daily", format }, path = dailyNotePath(date, daily);
    const found = dailyNoteClash(there ? [path.toUpperCase()] : [], date, daily);
    if (found) expect(found.path).toBe(path);
    if (there) expect(existingDailyNote([path], date, daily), format).toBe(found ? null : path);
    return found && (found.other ? formatDate(found.other, "YYYY-MM-DD") : "undated");
  };
  // The other day is named whether its note is there or not, and either way round.
  for (const there of [true, false]) {
    expect(clash("YYYY-DDDHmm", new Date(2026, 0, 1, 21, 34), there)).toBe("2026-01-12");
    expect(clash("YYYY-DDDHmm", new Date(2026, 0, 12, 1, 34), there)).toBe("2026-01-01");
    expect(clash("YYYY-MD", new Date(2026, 0, 11), there)).toBe("2026-11-01");
    expect(clash("YYMD", new Date(2026, 10, 1), there)).toBe("2026-01-11");
    expect(clash("MDHHmm", new Date(2026, 0, 11, 9, 5), there)).toBe("2026-11-01");
    // Weeks: Monday of week 1 at 11:34, or of week 11 at 1:34.
    expect(clash("GGGG-WEHmm", new Date(2025, 11, 29, 11, 34), there)).toBe("2026-03-09");
    expect(clash("YYYY-DDDHmm", new Date(2026, 0, 12, 9, 35), there)).toBeNull();
    // One name for a month, a week, or every year's day is what these say.
    for (const format of ["YYYY-MM", "GGGG-[W]WW", "[Welcome]", "MM-DD", "MM-DD HHmm", "YY-MM-DD", "YYMMDDHHmm", "YYYY-MM-DD", "GGGG-[W]WW-E HHmm", "YYYY/MM/DD", "X", "YYYY-MM-DD HHmm Z"])
      for (const date of [new Date(2026, 0, 1, 21, 34), new Date(2026, 5, 15, 9, 5), new Date(2025, 11, 28, 0, 0)]) expect(clash(format, date, there), `${format} ${date}`).toBeNull();
  }
  // A time and not the day: whose note is there can't be known, and where none is there is nothing against it.
  for (const format of ["YYYY HHmm", "HHmm", "YYYY-MM HHmmss", "YYYY ddd H", "GGGG-[W]WW LT", "D HHmm"]) for (const date of [new Date(2026, 0, 1, 21, 34), new Date(2025, 11, 31, 9, 5)]) {
    expect(clash(format, date, true), format).toBe("undated");
    expect(clash(format, date), format).toBeNull();
  }
  // A path that is not doubted is read back as that day's, in every format that names days.
  for (const format of ["YYYY-DDDHmm", "YYYYMDHm", "YYYY-MMDHm", "YYYYDDDkms", "HDDDYYYY", "XHms", "xs", "DMYYYY", "YYYYWMD", "YYYYMMDD", "YYYY/MM/YYYY-DDDD"]) for (let i = 0; i < 120; i++) {
    const date = new Date(2026, 0, 1 + ((i * 37) % 365), (i * 7) % 24, (i * 13) % 60, (i * 29) % 60, (i * 131) % 1000);
    const name = formatDate(date, format);
    expect(clash(format, date) === null, `${format} ${name}`).toBe(dateNamePattern(format).parse(name) === midnightOf(date));
  }
});

test("whatever a name leaves open about the time, every day that could have written it is found: checked against every hour of a year (S1208 TG r4)", () => {
  // Both at 13:00.
  expect(formatDate(dailyNoteClash([], new Date(2026, 10, 1, 13), { folder: "", format: "YYYY-MD A" })!.other!, "YYYY-MM-DD")).toBe("2026-01-11");
  // Formats with minutes are not in this: no whole hour writes most of them.
  const hours: Date[] = [];
  for (let t = new Date(2026, 0, 1).getTime(); t < new Date(2027, 0, 1).getTime(); t += 3600000) hours.push(new Date(t));
  for (const format of [
    "YYYY-MD", "YYYY-MD A", "YYYY-MD a", "aYYYYMD", "YYYYMD[ at] A", "YYYY-MD Z", "YYYY-MD ZZ A", "YYYY-MD H", "YYYY-MDH", "YYYY-MDh", "YYYY-MDh A", "YYYY-MDk", "YYYY-MDHH Z", "YYYY-MDhh ZZ",
    "YYYY-MD ss", "YYYY-MD SSS", "YYYY-MD SSSSS A", "YYMD A", "MD A", "DDDYYYY A", "YYYY-DDDH A", "GGGG-WE A", "YYYYWMD a", "YYYY-MD E A", "YYYY-MM-DD A", "YYYY-MM-DD Z",
  ]) {
    const daily = { folder: "", format }, pattern = dateNamePattern(format);
    // An offset tells no two days apart: in some zone or other each of them has it.
    const dated = format.replace(/ ?ZZ?/, "");
    const wrote = new Map<string, Map<number, Date>>();
    for (const t of hours) { const name = formatDate(t, dated), days = wrote.get(name) ?? new Map<number, Date>(); wrote.set(name, days.set(midnightOf(t), t)); }
    let i = 0, seen = 0;
    for (const [name, days] of wrote) {
      const more = days.size > 1;
      // All that collide at first, then a part of them and of the others.
      if (more ? seen++ > 60 && seen % 9 : i++ % 23) continue;
      for (const [day, date] of [...days].slice(0, 2)) {
        const other = dailyNoteClash([], date, daily)?.other ?? null;
        expect(!!other, `${format} ${name} ${date}`).toBe(more);
        if (other) expect(days.has(midnightOf(other)) && midnightOf(other) !== day, `${format} ${name}: ${other}`).toBe(true);
        else if (!/^(?:YYM|MD|GGGG)/.test(format)) expect(pattern.parse(formatDate(date, format)), `${format} ${name}`).toBe(day);
      }
    }
  }
});

test("an offset without an hour, and an hour the clocks go through twice (S1208 TG r4)", () => {
  // The day the clocks change, where they do: its offset at midnight is not the one after.
  const year = Array.from({ length: 365 }, (_, i) => new Date(2026, 0, 1 + i));
  const daily = { folder: "", format: "YYYY-MM-DD Z" };
  for (const day of year) for (const hour of [0, 1, 2, 3, 12, 23]) {
    const at = new Date(day.getTime() + hour * 3600000);
    const path = dailyNotePath(at, daily);
    expect(dailyNoteClash([path], at, daily), path).toBeNull();
    expect(dailyNoteList([path], daily).map((n) => n.time), path).toEqual([midnightOf(at)]);
    for (const format of ["YYYY-DDDHHmm Z", "YYYYMMDDHmm ZZ", "YYYY-MM-DDhmm Z"]) expect(dateNamePattern(format).parse(formatDate(at, format)), formatDate(at, format)).toBe(midnightOf(at));
  }
});

test("a name written in another time zone is read as the day it was written on, or as none (S1208 TG r5)", () => {
  // Samoa had no 30 December 2011: there that day's notes are no day's, and still in the way of the others (r6).
  const years: [number, string[]][] = [[2025, ["America/New_York", "America/Chicago", "Asia/Kolkata", "Australia/Lord_Howe", "UTC"]], [2011, ["Pacific/Apia", "Pacific/Honolulu", "UTC"]]];
  for (const [year, zones] of years) for (const format of ["YYYY-MD ZZ", "YYYY-MD A Z", "YYYY-MDHH ZZ", "YYYY-DDDH ZZ", "YYYY-DDDhA ZZ", "YYYY-MM-DD Z", "YYYYMMDDHH ZZ", "YYYY-MDHH", "YYYY-DDDH", "YYYY-DDDhA", "YYYY-MM-DD H"]) {
    // Every day that has a name, at any hour of the clock: in UTC there is each of them, every day.
    vi.stubEnv("TZ", "UTC");
    const dated = format.replace(/ ?ZZ?/, ""), days = new Map<string, Set<string>>();
    for (let t = Date.UTC(year, 0, 1); t < Date.UTC(year + 1, 0, 1); t += 3600000) { const name = formatDate(new Date(t), dated); days.set(name, (days.get(name) ?? new Set()).add(new Date(t).toDateString())); }
    for (const from of zones) {
      vi.stubEnv("TZ", from);
      // Every 17 hours, up to the last day of the year.
      const names = Array.from({ length: 515 }, (_, i) => new Date(year, 0, 1, i * 17)).map((at) => ({ at, name: formatDate(at, format), day: at.toDateString(), alone: days.get(formatDate(at, dated))!.size === 1 }));
      expect(names.some((n) => n.alone)).toBe(true);
      for (const { at, name, alone } of names.filter((_, i) => i % 9 === 0)) expect(!dailyNoteClash([], at, { folder: "", format })?.other, `${format} ${name} in ${from}`).toBe(alone);
      for (const to of zones) {
        vi.stubEnv("TZ", to);
        for (const { name, day, alone } of names) {
          const time = dateNamePattern(format).parse(name), here = new Date(day).toDateString() === day;
          expect(time === null ? null : new Date(time).toDateString(), `${format} ${name}, ${from} to ${to}`).toBe(alone && here ? day : null);
        }
      }
    }
  }
});

test("an hour the clocks skip here was one elsewhere; a time stamp with an offset has its day there (S1208 TG r5)", () => {
  // 13 March at 2:00, which New York did not have that day, or 7 January at 22:00.
  vi.stubEnv("TZ", "America/New_York");
  const daily = { folder: "", format: "YYYY-DDDH" }, jan = new Date(2022, 0, 7, 22);
  expect(dailyNotePath(jan, daily)).toBe("2022-722.md");
  expect(formatDate(dailyNoteClash([], jan, daily)!.other!, "YYYY-MM-DD")).toBe("2022-03-13");
  expect(existingDailyNote(["2022-722.md"], jan, daily)).toBeNull();
  expect(dailyNoteList(["2022-722.md"], daily)).toEqual([]);
  // Half past midnight in New York is the evening before in Chicago.
  for (const format of ["X ZZ", "xZZ", "YYYY-MM-DD X ZZ", "YYYY-MM-DD HHmm x Z", "XHmm ZZ"]) {
    const spec = { folder: "", format };
    vi.stubEnv("TZ", "America/New_York");
    const path = dailyNotePath(new Date(2026, 0, 11, 0, 30), spec);
    vi.stubEnv("TZ", "America/Chicago");
    expect(dailyNoteList([path], spec), format).toEqual([{ path, time: new Date(2026, 0, 11).getTime() }]);
    expect(existingDailyNote([path], new Date(2026, 0, 10, 23, 30), spec), format).toBeNull();
    expect(existingDailyNote([path], new Date(2026, 0, 11, 9), spec), format).toBe(path);
  }
});
