// Opening a daily note (editorHost.ts), where a date format gives two days one name: what is typed for one day
// must never go into another's note (S1208 TG r3).
import { afterEach, beforeEach, expect, test, vi } from "vitest";

const said = vi.hoisted(() => [] as string[]);
vi.mock("./shell/notice", () => ({ notice: (lines: string[]) => said.push(lines.join(" ")) }));
vi.mock("./bases/notice", () => ({ baseNotice: (line: string) => said.push(line) }));
const files = vi.hoisted(() => new Map<string, string>());
vi.mock("./fileOps", () => ({
  createNote: async (ws: { vault: { notes: { path: string }[] } }, path: string, text: string) => {
    await new Promise((done) => setTimeout(done, 5));
    if (files.has(path)) throw new Error(`${path} exists`);
    files.set(path, text);
    ws.vault.notes = [...ws.vault.notes, { path }];
    return { path };
  },
}));
const { openDailyNote } = await import("./editorHost");
const { settings } = await import("./settings/store");
const { formatDate } = await import("./settings/dateFormat");
const { dailyNoteDays } = await import("./shell/calendarGrid");

type At = [year: number, month: number, day: number, hour: number, minute: number];

/** A vault with these notes; `opened` is what was opened, in order, and `write` types into it as someone would. */
function vault(format: string, notes: Record<string, string> = {}) {
  files.clear();
  for (const [path, text] of Object.entries(notes)) files.set(path, text);
  vi.spyOn(settings, "get").mockImplementation(((file: string) => (file === "daily-notes.json" ? { folder: "", format, template: "" } : { dateFormat: "", timeFormat: "" })) as never);
  const opened: string[] = [];
  const ws = { vault: { notes: Object.keys(notes).map((path) => ({ path })) }, open: async (path: string) => void opened.push(path), resolve: () => null };
  const open = (...at: At) => openDailyNote(ws as never, new Date(...at));
  const write = async (text: string, ...at: At) => {
    const before = opened.length;
    await open(...at);
    if (opened.length > before) files.set(opened.at(-1)!, files.get(opened.at(-1)!) + text);
  };
  return { opened, open, write };
}
beforeEach(() => { said.length = 0; });
afterEach(() => void vi.unstubAllEnvs());

test("a note that may be another day's is not opened for this one, nor written to", async () => {
  // 12 January at 1:34, or 1 January at 21:34.
  const { opened, write } = vault("YYYY-DDDHmm", { "2026-12134.md": "the 12th" });
  await write(" typed on the 1st", 2026, 0, 1, 21, 34);
  expect([...files]).toEqual([["2026-12134.md", "the 12th"]]);
  expect(opened).toEqual([]);
  expect(said).toHaveLength(1);
  for (const part of ["2026-12134.md", "YYYY-DDDHmm", "1 January 2026", "12 January 2026"]) expect(said[0]).toContain(part);
  // Whose it is can't be told for the 12th either.
  await write(" typed on the 12th", 2026, 0, 12, 1, 34);
  expect([...files]).toEqual([["2026-12134.md", "the 12th"]]);
  expect(said).toHaveLength(2);
});

test("two days asked for one after the other, or at once, never get one note", async () => {
  for (const atOnce of [false, true]) {
    const { opened, write } = vault("YYYY-DDDHmm");
    const first = write("12th", 2026, 0, 12, 1, 34);
    if (!atOnce) await first;
    await Promise.all([first, write("1st", 2026, 0, 1, 21, 34)]);
    expect([opened, [...files]]).toEqual([[], []]);
  }
  expect(said).toHaveLength(4);
});

test("a day whose own note can be told opens it, also at a moment whose name is another day's too", async () => {
  const { opened, open } = vault("YYYY-DDDHmm", { "2026-12134.md": "?", "2026-1935.md": "the 1st, 9:35" });
  await open(2026, 0, 1, 21, 34);
  await open(2026, 0, 12, 9, 35);
  await open(2026, 0, 12, 1, 34);
  expect(opened).toEqual(["2026-1935.md", "2026-12935.md", "2026-12935.md"]);
  expect(said).toEqual([]);
});

test("a name with a time and no day: a note that is there, or being made for another day, is left alone", async () => {
  const { opened, write } = vault("YYYY HHmm", { "2026 0915.md": "some day" });
  await write("!", 2026, 1, 3, 9, 15);
  expect([opened, files.get("2026 0915.md"), said.length]).toEqual([[], "some day", 1]);
  expect(said[0]).toContain("does not say which day");
  await Promise.all([write("3 Feb", 2026, 1, 3, 9, 16), write("4 Feb", 2026, 1, 4, 9, 16)]);
  expect([opened, files.get("2026 0916.md"), said.length]).toEqual([["2026 0916.md"], "3 Feb", 2]);
});

test("one note for a month, and one day asked for twice at once, open as before", async () => {
  const month = vault("YYYY-MM");
  await Promise.all([month.open(2026, 0, 12, 1, 34), month.open(2026, 0, 1, 21, 34)]);
  await month.open(2026, 0, 31, 9, 0);
  expect([month.opened, [...files.keys()]]).toEqual([["2026-01.md", "2026-01.md", "2026-01.md"], ["2026-01.md"]]);
  const day = vault("YYYY-MM-DD HHmm");
  await Promise.all([day.open(2026, 0, 12, 1, 34), day.open(2026, 0, 12, 1, 34)]);
  await day.open(2026, 0, 12, 17, 0);
  expect([day.opened.length, [...files.keys()]]).toEqual([3, ["2026-01-12 0134.md"]]);
  expect(said).toEqual([]);
});

test("AM or PM without an hour: two afternoons with one name never get one note either (S1208 TG r4)", async () => {
  const jan: At = [2026, 0, 11, 13, 0], nov: At = [2026, 10, 1, 13, 0];
  for (const [format, name] of [["YYYY-MD A", "2026-111 PM.md"], ["YYYY-MD a", "2026-111 pm.md"], ["AYYYYMD", "PM2026111.md"]]) {
    const refused = (times: number) => {
      expect(said, format).toHaveLength(times);
      for (const line of said) for (const part of [name, format, "11 January 2026", "1 November 2026"]) expect(line).toContain(part);
      said.length = 0;
    };
    // The note of one of them is there.
    const there = vault(format, { [name]: "January's" });
    await there.write(" typed in November", ...nov);
    await there.write(" typed in January", ...jan);
    expect([there.opened, [...files]]).toEqual([[], [[name, "January's"]]]);
    refused(2);
    // None is, and they are asked for in turn, either one first, and at once.
    for (const [first, second] of [[jan, nov], [nov, jan]] as const) for (const atOnce of [false, true]) {
      const empty = vault(format);
      const one = empty.write("first", ...first);
      if (!atOnce) await one;
      await Promise.all([one, empty.write("second", ...second)]);
      expect([empty.opened, [...files]]).toEqual([[], []]);
      refused(2);
    }
  }
  // An afternoon no other day has the name of is that day's.
  const free = vault("YYYY-MD A");
  await free.write("the 31st", 2026, 0, 31, 13, 0);
  await free.write(", later", 2026, 0, 31, 15, 0);
  expect([[...files], said]).toEqual([[["2026-131 PM.md", "the 31st, later"]], []]);
});

test("a note synced from another time zone: its offset, not this machine's, says which days can have its name (S1208 TG r5)", async () => {
  const jan: At = [2025, 0, 11, 13, 0], nov = (hour: number, minute = 0): At => [2025, 10, 1, hour, minute];
  const dots = (format: string) => [...dailyNoteDays([...files.keys()].map((path) => ({ path })), "", format)];
  for (const [format, name] of [["YYYY-MD ZZ", "2025-111 -0500.md"], ["YYYY-MD Z", "2025-111 -05:00.md"], ["ZZ YYYYMD", "-0500 2025111.md"], ["YYYY-MD HHmm ZZ", "2025-111 1300 -0500.md"]]) {
    vi.stubEnv("TZ", "America/New_York");
    expect(`${formatDate(new Date(...jan), format)}.md`).toBe(name);
    // In Chicago -0500 is the summer's offset: 1 November has it, 11 January does not.
    vi.stubEnv("TZ", "America/Chicago");
    const { opened, write } = vault(format, { [name]: "January's" });
    for (const at of [nov(13), nov(9, 30), nov(23), jan]) {
      await write(" typed here", ...at);
      expect([opened, [...files]], `${format} ${at}`).toEqual([[], [[name, "January's"]]]);
      expect(said, `${format} ${at}`).toHaveLength(1);
      for (const part of [format, "11 January 2025", "1 November 2025"]) expect(said[0]).toContain(part);
      said.length = 0;
    }
    expect(dots(format), format).toEqual([]);
  }
  // A date only one day has: that day's note is found under the other offset, and November gets its own.
  const { opened, write } = vault("YYYY-MM-DD ZZ", { "2025-01-11 -0500.md": "January's" });
  await write(", more", ...jan);
  await write("November's", ...nov(13));
  await write(", later", ...nov(23));
  expect([...files]).toEqual([["2025-01-11 -0500.md", "January's, more"], ["2025-11-01 -0500.md", "November's, later"]]);
  expect([opened.length, said, dots("YYYY-MM-DD ZZ")]).toEqual([3, [], [new Date(2025, 0, 11).getTime(), new Date(2025, 10, 1).getTime()]]);
});

// Samoa went from 29 to 31 December 2011. Hawaii, at the offset Samoa had until then, did not (S1208 TG r6).
const dec = (day: number): At => [2011, 11, day, 13, 5];
/** A vault in Samoa with the note Hawaii made on the 30th. */
function syncedToSamoa(format: string) {
  vi.stubEnv("TZ", "Pacific/Honolulu");
  const name = `${formatDate(new Date(...dec(30)), format)}.md`;
  vi.stubEnv("TZ", "Pacific/Apia");
  expect(new Date(...dec(30)).getDate()).toBe(31);
  const dots = () => [...dailyNoteDays([...files.keys()].map((path) => ({ path })), "", format)];
  return { name, dots, ...vault(format, { [name]: "the 30th's" }) };
}

// Hawaii's name is day 364 at :05, or day 36 at :45.
test.each<[string, At, string[]]>([
  ["by its own name", [2011, 1, 5, 13, 45], ["5 February", "30 December"]],
  ["by a name read back", [2011, 1, 5, 13, 46], ["5 February", "30 December"]],
  ["the day after it", dec(31), ["31 December", "5 February"]],
])("a note from a day this time zone never had is not opened for another: %s", async (_, at, days) => {
  const { name, opened, write } = syncedToSamoa("YYYY-DDDm ZZ");
  expect(name).toBe("2011-3645 -1000.md");
  await write(" typed here", ...at);
  expect([opened, [...files]]).toEqual([[], [[name, "the 30th's"]]]);
  expect(said).toHaveLength(1);
  for (const day of days) expect(said[0]).toContain(`${day} 2011`);
});

test("a note from a day this time zone never had: no dot, and a day whose name leaves no doubt gets its own note", async () => {
  const { name, dots, write } = syncedToSamoa("YYYY-DDDm ZZ");
  await write("the 5th's", 2011, 1, 5, 13, 7);
  expect([[...files], said]).toEqual([[[name, "the 30th's"], ["2011-367 -1000.md", "the 5th's"]], []]);
  files.delete("2011-367 -1000.md");
  expect(dots()).toEqual([]);
});

// These name the 30th without a doubt, and the calendar here has no place for it. The 31st at 13:05 is the same moment.
test.each(["X ZZ", "x Z", "YYYY-MM-DD X ZZ", "YYYY-MM-DD ZZ", "YYYY-DDDD"])("a note from a day this time zone never had is not the next day's: %s", async (format) => {
  const { name, dots, opened, write } = syncedToSamoa(format);
  await write("the 31st's", ...dec(31));
  await write(", later", 2011, 11, 31, 20, 0);
  await write("the 29th's", ...dec(29));
  expect([opened.includes(name), files.get(name), [...files.values()], said]).toEqual([false, "the 30th's", ["the 30th's", "the 31st's, later", "the 29th's"], []]);
  expect(dots()).toEqual([new Date(2011, 11, 29).getTime(), new Date(2011, 11, 31).getTime()]);
  for (const path of files.keys()) if (path !== name) files.delete(path);
  expect(dots()).toEqual([]);
});
