// Dates in the formats Obsidian's Daily notes and Templates settings use
// (Moment.js tokens: every one but the eras, the time zone's name and years
// of five digits; text in [brackets] is kept as is). A letter that is a token
// for Moment is one here too, or the same setting would name a day's note
// differently in the two apps. Free of the DOM; English names, and the English
// locale's weeks for w and gggg (they start on Sunday; week 1 holds 1 January).

const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
const DAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
const TOKENS = /\[([^\]]*)\]|YYYY|YY|Y|y{1,4}|GGGG|GG|gggg|gg|MMMM|MMM|MM|Mo|M|DDDD|DDDo|DDD|Do|DD|D|dddd|ddd|dd|do|d|E|e|HH|H|hh|h|kk|k|mm|m|ss|s|S{1,9}|A|a|Qo|Q|WW|Wo|W|ww|wo|w|ZZ|Z|X|x/g;
/** The ready-made formats of the English locale, written out before anything else is read. */
const LONG: Record<string, string> = {
  LTS: "h:mm:ss A", LT: "h:mm A",
  L: "MM/DD/YYYY", LL: "MMMM D, YYYY", LLL: "MMMM D, YYYY h:mm A", LLLL: "dddd, MMMM D, YYYY h:mm A",
  l: "M/D/YYYY", ll: "MMM D, YYYY", lll: "MMM D, YYYY h:mm A", llll: "ddd, MMM D, YYYY h:mm A",
};
const expand = (format: string) => format.replace(/\[[^\]]*\]|LTS|LT|L{1,4}|l{1,4}/g, (m) => LONG[m] ?? m);
/** Tokens a time of day fills in: a daily note's name does not have to agree with them. */
const TIME_TOKEN = /^(?:HH|H|hh|h|kk|k|mm|m|ss|s|S+|A|a|ZZ|Z)$/;
/** Seconds or milliseconds since 1970: a moment, so a day too. */
const STAMP = /^[Xx]$/;
const YEAR_TOKEN = /^(?:YYYY|Y|y{1,4})$/;

const pad = (n: number) => String(n).padStart(2, "0");
const ordinal = (n: number) => {
  const s = ["th", "st", "nd", "rd"];
  const v = n % 100;
  return n + (s[(v - 20) % 10] || s[v] || s[0]);
};

/**
 * The week `d` is in and the year that week belongs to, for weeks starting on
 * `firstDay` (0 Sunday, 1 Monday) whose week 1 holds 1 January (`anchor` 6) or
 * the year's first Thursday (ISO, `anchor` 3): the year of the week's day
 * `anchor` days after its start.
 */
function week(d: Date, firstDay: number, anchor: number): { week: number; year: number } {
  const t = new Date(Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()));
  t.setUTCDate(t.getUTCDate() - ((t.getUTCDay() - firstDay + 7) % 7) + anchor);
  const yearStart = Date.UTC(t.getUTCFullYear(), 0, 1);
  return { week: Math.floor((t.getTime() - yearStart) / 86400000 / 7) + 1, year: t.getUTCFullYear() };
}
/** ISO weeks (Moment's W and GGGG): Monday first, week 1 holds the year's first Thursday. */
const isoWeek = (d: Date) => week(d, 1, 3);
/** English-locale weeks (Moment's w and gggg): Sunday first, week 1 holds 1 January. */
const localeWeek = (d: Date) => week(d, 0, 6);

export function formatDate(d: Date, format: string): string {
  return expand(format).replace(TOKENS, (tok, literal: string | undefined) => (literal !== undefined ? literal : formatToken(d, tok)));
}

const dayOfYear = (d: Date) => Math.round((Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()) - Date.UTC(d.getFullYear(), 0, 1)) / 86400000) + 1;
/** The offset from UTC, "+01:00" or "+0100". */
function offset(d: Date, colon: string): string {
  const min = -d.getTimezoneOffset();
  return `${min < 0 ? "-" : "+"}${pad(Math.floor(Math.abs(min) / 60))}${colon}${pad(Math.abs(min) % 60)}`;
}

/** One token of a format, as `d` writes it. */
function formatToken(d: Date, tok: string): string {
  if (tok[0] === "S") return String(d.getMilliseconds()).padStart(3, "0").padEnd(9, "0").slice(0, tok.length);
  if (tok[0] === "y") return String(d.getFullYear()).padStart(tok.length, "0");
  const h12 = d.getHours() % 12 || 12;
  switch (tok) {
    case "YYYY": return String(d.getFullYear());
    case "Y": return String(d.getFullYear());
    case "YY": return pad(d.getFullYear() % 100);
    case "GGGG": return String(isoWeek(d).year);
    case "GG": return pad(isoWeek(d).year % 100);
    case "gggg": return String(localeWeek(d).year);
    case "gg": return pad(localeWeek(d).year % 100);
    case "MMMM": return MONTHS[d.getMonth()];
    case "MMM": return MONTHS[d.getMonth()].slice(0, 3);
    case "MM": return pad(d.getMonth() + 1);
    case "M": return String(d.getMonth() + 1);
    case "Mo": return ordinal(d.getMonth() + 1);
    case "DDDD": return String(dayOfYear(d)).padStart(3, "0");
    case "DDD": return String(dayOfYear(d));
    case "DDDo": return ordinal(dayOfYear(d));
    case "Do": return ordinal(d.getDate());
    case "DD": return pad(d.getDate());
    case "D": return String(d.getDate());
    case "dddd": return DAYS[d.getDay()];
    case "ddd": return DAYS[d.getDay()].slice(0, 3);
    case "dd": return DAYS[d.getDay()].slice(0, 2);
    case "d": case "e": return String(d.getDay());
    case "do": return ordinal(d.getDay());
    case "E": return String(d.getDay() || 7);
    case "HH": return pad(d.getHours());
    case "H": return String(d.getHours());
    case "kk": return pad(d.getHours() || 24);
    case "k": return String(d.getHours() || 24);
    case "hh": return pad(h12);
    case "h": return String(h12);
    case "mm": return pad(d.getMinutes());
    case "m": return String(d.getMinutes());
    case "ss": return pad(d.getSeconds());
    case "s": return String(d.getSeconds());
    case "A": return d.getHours() < 12 ? "AM" : "PM";
    case "a": return d.getHours() < 12 ? "am" : "pm";
    case "Q": return String(Math.floor(d.getMonth() / 3) + 1);
    case "Qo": return ordinal(Math.floor(d.getMonth() / 3) + 1);
    case "WW": return pad(isoWeek(d).week);
    case "W": return String(isoWeek(d).week);
    case "Wo": return ordinal(isoWeek(d).week);
    case "ww": return pad(localeWeek(d).week);
    case "w": return String(localeWeek(d).week);
    case "wo": return ordinal(localeWeek(d).week);
    case "Z": return offset(d, ":");
    case "ZZ": return offset(d, "");
    case "X": return String(Math.floor(d.getTime() / 1000));
    case "x": return String(d.getTime());
    default: return tok;
  }
}

const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\/]/g, "\\$&");

const patterns = new Map<string, { parse(name: string): number | null }>();

/**
 * A pattern matching names written in a format, with the date parts
 * captured, for telling daily notes apart and putting them in order. A name
 * is that day's only if every date part agrees with it: the year in
 * `YYYY/MM/YYYY-MM-DD` both times, the weekday, the week number. The day is
 * a time stamp's (X, x), here where this is run, when the format has one;
 * else the day of the year's (DDDD); else the month's and the day's.
 */
export function dateNamePattern(format: string): { parse(name: string): number | null } {
  let pattern = patterns.get(format);
  if (!pattern) {
    if (patterns.size > 32) patterns.clear();
    patterns.set(format, (pattern = buildPattern(format)));
  }
  return pattern;
}

function buildPattern(written: string): { parse(name: string): number | null } {
  const format = expand(written);
  // The date tokens in the order they are captured. Literals and times are not captured.
  const tokens: string[] = [];
  let src = "";
  let last = 0;
  let timed = false;
  for (const m of format.matchAll(TOKENS)) {
    src += escape(format.slice(last, m.index));
    last = m.index! + m[0].length;
    const tok = m[0];
    if (m[1] !== undefined) {
      src += escape(m[1]);
      continue;
    }
    if (TIME_TOKEN.test(tok)) {
      timed = true;
      src += tok === "A" || tok === "a" ? "(?:AM|PM|am|pm)" : tok[0] === "Z" ? "[+-]\\d\\d:?\\d\\d" : tok[0] === "S" ? "\\d+" : "\\d{1,2}";
      continue;
    }
    tokens.push(tok);
    if (STAMP.test(tok)) src += "(-?\\d+)";
    else if (YEAR_TOKEN.test(tok) || tok === "GGGG" || tok === "gggg") src += "(\\d{4})";
    else if (tok === "MMMM" || tok === "MMM") src += `(${MONTHS.map((n) => (tok === "MMM" ? n.slice(0, 3) : n)).join("|")})`;
    else if (tok.endsWith("o")) src += "(\\d{1,3}(?:st|nd|rd|th))";
    else if (tok === "DDDD") src += "(\\d{3})";
    else if (tok === "DDD") src += "(\\d{1,3})";
    else if (tok === "dddd" || tok === "ddd" || tok === "dd") src += `(${DAYS.map((n) => (tok === "dddd" ? n : n.slice(0, tok.length))).join("|")})`;
    else if (tok.length === 2) src += "(\\d{2})";
    else src += "(\\d{1,2})";
  }
  src += escape(format.slice(last));
  const regex = new RegExp(`^${src}$`);
  const yearAt = tokens.findIndex((t) => YEAR_TOKEN.test(t));
  const monthAt = tokens.findIndex((t) => t === "MM" || t === "M" || t === "Mo" || t === "MMMM" || t === "MMM");
  const dayAt = tokens.findIndex((t) => t === "DD" || t === "D" || t === "Do");
  const monthNumber = /^M(?:M|o)?$/.test(tokens[monthAt] ?? "");
  const yearDayAt = tokens.findIndex((t) => t.startsWith("DDD"));
  const stampAt = tokens.findIndex((t) => STAMP.test(t));
  // A month's note with a time in its name is not the first of the month's. (Without a time its one path is found as it is.)
  if (stampAt < 0 && (yearAt < 0 || (timed && yearDayAt < 0 && (monthAt < 0 || dayAt < 0)))) return { parse: () => null };
  // What else has to agree with the day: a repeat of the year, month or day
  // token must be the same value; anything else is written out and compared.
  // The year, month and day themselves are proven by the calendar check below,
  // unless a stamp or the day of the year named the day.
  // Do's suffix must match. M, D, W and w are compared in partAgrees.
  const checks: [at: number, same: number][] = [];
  tokens.forEach((tok, i) => {
    const first = tokens.indexOf(tok);
    const byMonth = stampAt < 0 && yearDayAt < 0;
    if (i === (stampAt < 0 ? yearAt : stampAt) || (byMonth && ((i === monthAt && tok !== "M" && tok !== "Mo") || (i === dayAt && tok === "DD")))) return;
    checks.push([i, first < i && (first === yearAt || first === monthAt || first === dayAt) ? first : -1]);
  });
  return {
    parse(name) {
      const m = regex.exec(name);
      if (!m) return null;
      const date = stampAt >= 0 ? stampDay(m[stampAt + 1], tokens[stampAt]) : namedDay(m);
      if (!date) return null;
      // Every other date part as that day writes it ("2026/09/2026-10-03" is not 3 October).
      for (const [i, same] of checks) {
        const tok = tokens[i];
        if (STAMP.test(tok) ? stampDay(m[i + 1], tok)?.getTime() !== date.getTime() : !partAgrees(m[i + 1], same < 0 ? formatToken(date, tok) : m[same + 1], tok)) return null;
      }
      return date.getTime();
    },
  };

  function namedDay(m: RegExpExecArray): Date | null {
    const y = Number(m[yearAt + 1]);
    const mo = monthAt < 0 || yearDayAt >= 0 ? 0 : monthNumber ? parseInt(m[monthAt + 1], 10) - 1 : MONTHS.findIndex((n) => n.startsWith(m[monthAt + 1]));
    const d = yearDayAt >= 0 ? parseInt(m[yearDayAt + 1], 10) : dayAt < 0 ? 1 : parseInt(m[dayAt + 1], 10);
    // Date rolls 2026-02-29 to 1 March and 2026-13-40 into 2027. A daily
    // note name has to be that calendar day, or it is not one.
    const date = new Date(y, mo, d);
    if (date.getFullYear() !== y || (yearDayAt < 0 && (date.getMonth() !== mo || date.getDate() !== d))) return null;
    return date;
  }
}

/** The day a time stamp falls on here, or null when it is no time at all. */
function stampDay(captured: string, tok: string): Date | null {
  const at = new Date(Number(captured) * (tok === "X" ? 1000 : 1));
  return Number.isNaN(at.getTime()) ? null : new Date(at.getFullYear(), at.getMonth(), at.getDate());
}

/**
 * `captured` agrees with `expected`. M, D, W and w also accept one leading
 * zero ("03" and "3"): Moment's strict parse does, so a note named that way
 * in an Obsidian or Cinder vault is still that day. Grove writes the short form.
 */
function partAgrees(captured: string, expected: string, tok: string): boolean {
  if (captured === expected) return true;
  if (tok !== "M" && tok !== "D" && tok !== "W" && tok !== "w") return false;
  const n = Number(captured);
  return captured !== "" && Number.isInteger(n) && n === Number(expected);
}

/** A format segment that never writes text (`//`, `[]`) is not a folder. */
const writesText = (part: string) => part !== "" && formatDate(new Date(2000, 0, 1), part) !== "";

/** The daily notes folder and date format as a path's parts are joined: no empty folders, no ".md". */
const dailyParts = (folder: string, format: string) => ({
  prefix: folder.trim().split("/").filter(Boolean).join("/"),
  format: (format.trim() || "YYYY-MM-DD").split("/").filter(writesText).join("/") || "YYYY-MM-DD",
});
const joinPath = (prefix: string, name: string) => (prefix ? `${prefix}/${name}` : name);

/**
 * Where the daily note for `date` goes: the daily notes folder, then the
 * date in the format, which can hold folders of its own (`YYYY/MM/YYYY-MM-DD`).
 */
export function dailyNotePath(date: Date, daily: { folder: string; format: string }): string {
  const { prefix, format } = dailyParts(daily.folder, daily.format);
  return `${joinPath(prefix, formatDate(date, format).split("/").filter(Boolean).join("/"))}.md`;
}

/** The daily notes among `paths`, oldest first: notes under the folder whose path there fits the format. */
export function dailyNoteList(paths: Iterable<string>, daily: { folder: string; format: string }): { path: string; time: number }[] {
  const { prefix, format } = dailyParts(daily.folder, daily.format);
  const start = prefix ? `${prefix}/` : "";
  const pattern = dateNamePattern(format);
  const out: { path: string; time: number }[] = [];
  for (const path of paths) {
    if (!path.startsWith(start) || !/\.md$/i.test(path)) continue;
    const time = pattern.parse(path.slice(start.length, -3));
    if (time !== null) out.push({ path, time });
  }
  return out.sort((a, b) => a.time - b.time);
}

/** In a `dailyNoteList`, the daily note before (`dir` -1) or after (1) `path`; null at either end or when `path` is not one. */
export function adjacentDailyNote(list: readonly { path: string }[], path: string | null, dir: 1 | -1): string | null {
  if (!path) return null;
  const i = list.findIndex((n) => n.path === path);
  return i < 0 ? null : (list[i + dir]?.path ?? null);
}

/**
 * A daily note for `date` already among `paths`. The path Grove would write
 * wins; otherwise a name the format still reads (a leading zero on M, D, W or w).
 * Null when that day has no note yet, and the caller writes the strict path.
 */
export function existingDailyNote(paths: Iterable<string>, date: Date, daily: { folder: string; format: string }): string | null {
  const all = [...paths];
  const strict = dailyNotePath(date, daily).toLowerCase();
  const exact = all.find((path) => path.toLowerCase() === strict);
  if (exact) return exact;
  const day = new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime();
  return dailyNoteList(all, daily).find((n) => n.time === day)?.path ?? null;
}

/**
 * A template's text with Obsidian's variables filled in: {{title}},
 * {{date}} and {{time}} (in the Templates settings' formats), and
 * {{date:FORMAT}} / {{time:FORMAT}} for a one-off format.
 */
export function fillTemplate(text: string, title: string, now: Date, dateFormat: string, timeFormat: string): string {
  return text.replace(/\{\{\s*(title|date|time)\s*(?::([^}]*))?\}\}/gi, (_m, name: string, format: string | undefined) => {
    const key = name.toLowerCase();
    if (key === "title") return title;
    return formatDate(now, format?.trim() || (key === "date" ? dateFormat : timeFormat));
  });
}
