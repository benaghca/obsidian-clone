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

/** What a format writes: a Date, or a clock of some other zone (`clockOf`). */
export type Clock = Pick<Date, "getFullYear" | "getMonth" | "getDate" | "getDay" | "getHours" | "getMinutes" | "getSeconds" | "getMilliseconds" | "getTimezoneOffset" | "getTime">;
/** A clock showing `shown`'s UTC date and time, `ahead` minutes ahead of UTC. This machine's zone has no part in it, nor the hours that one skips. */
const clockOf = (shown: Date, ahead: number): Clock => ({
  getFullYear: () => shown.getUTCFullYear(), getMonth: () => shown.getUTCMonth(), getDate: () => shown.getUTCDate(), getDay: () => shown.getUTCDay(),
  getHours: () => shown.getUTCHours(), getMinutes: () => shown.getUTCMinutes(), getSeconds: () => shown.getUTCSeconds(), getMilliseconds: () => shown.getUTCMilliseconds(),
  getTimezoneOffset: () => -ahead, getTime: () => shown.getTime() - ahead * 60000,
});
/**
 * A day of the calendar, as its midnight in UTC: two of them are the same day if their `getTime` is. Never a local
 * Date: a zone may have gone without that day (Samoa without 30 December 2011), and a Date there is the next one.
 */
const dayOn = (year: number, month: number, day: number) => clockOf(new Date(Date.UTC(year, month, day)), 0);
const dayOfClock = (d: Clock) => dayOn(d.getFullYear(), d.getMonth(), d.getDate());
/** A day's midnight here, or null when there was no such day here. */
function midnightHere(day: Clock): number | null {
  const here = new Date(day.getFullYear(), day.getMonth(), day.getDate());
  return dayOfClock(here).getTime() === day.getTime() ? here.getTime() : null;
}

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
function week(d: Clock, firstDay: number, anchor: number): { week: number; year: number } {
  const t = new Date(Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()));
  t.setUTCDate(t.getUTCDate() - ((t.getUTCDay() - firstDay + 7) % 7) + anchor);
  const yearStart = Date.UTC(t.getUTCFullYear(), 0, 1);
  return { week: Math.floor((t.getTime() - yearStart) / 86400000 / 7) + 1, year: t.getUTCFullYear() };
}
/** ISO weeks (Moment's W and GGGG): Monday first, week 1 holds the year's first Thursday. */
const isoWeek = (d: Clock) => week(d, 1, 3);
/** English-locale weeks (Moment's w and gggg): Sunday first, week 1 holds 1 January. */
const localeWeek = (d: Clock) => week(d, 0, 6);

export function formatDate(d: Clock, format: string): string {
  return expand(format).replace(TOKENS, (tok, literal: string | undefined) => (literal !== undefined ? literal : formatToken(d, tok)));
}

const dayOfYear = (d: Clock) => Math.round((Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()) - Date.UTC(d.getFullYear(), 0, 1)) / 86400000) + 1;
/** The offset from UTC, "+01:00" or "+0100". */
function offset(d: Clock, colon: string): string {
  const min = -d.getTimezoneOffset();
  return `${min < 0 ? "-" : "+"}${pad(Math.floor(Math.abs(min) / 60))}${colon}${pad(Math.abs(min) % 60)}`;
}

/** One token of a format, as `d` writes it. */
function formatToken(d: Clock, tok: string): string {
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

interface NamePattern {
  /** The day a name is the note of, as its midnight here, or null. */
  parse(name: string): number | null;
  /**
   * What stands against the name the format writes for `date` being that day's: another day it writes the same
   * name for; "undated" when the name has a time but not the day; null when nothing does. Days a format gives one
   * name on purpose (a month's note, `YYYY-MM`) are no doubt.
   */
  doubt(date: Date): Clock | "undated" | null;
}
const patterns = new Map<string, NamePattern>();

/**
 * How a token is written: its text, and the fewest and most characters. Padded
 * tokens have all their digits, and a time is a time of day, or the digits of
 * a date and a time without a gap could be shared out in more ways than the
 * format can write. Where the format pads nothing, one leading zero is read too.
 */
function tokenText(tok: string): [pattern: string, min: number, max: number] {
  const names = (all: string[], length?: number): [string, number, number] => [all.map((n) => n.slice(0, length)).join("|"), length ?? 3, length ?? 9];
  if (tok[0] === "S") return [`\\d{${tok.length}}`, tok.length, tok.length];
  if (YEAR_TOKEN.test(tok) || tok === "GGGG" || tok === "gggg") return ["\\d{4}", 4, 4];
  if (tok.length > 1 && tok.endsWith("o")) return ["\\d{1,3}(?:st|nd|rd|th)", 3, 5];
  switch (tok) {
    // Up to the year 2286. A digit more would be the time's or the date's beside it.
    case "X": return ["-?(?:0|[1-9]\\d{0,9})", 1, 11];
    case "x": return ["-?(?:0|[1-9]\\d{0,12})", 1, 14];
    case "MMMM": return names(MONTHS);
    case "MMM": return names(MONTHS, 3);
    case "dddd": return names(DAYS);
    case "ddd": case "dd": return names(DAYS, tok.length);
    case "DDDD": return ["\\d{3}", 3, 3];
    case "DDD": return ["\\d{1,3}", 1, 3];
    case "HH": return ["[01]\\d|2[0-3]", 2, 2];
    case "H": return ["[01]?\\d|2[0-3]", 1, 2];
    case "kk": return ["0[1-9]|1\\d|2[0-4]", 2, 2];
    case "k": return ["0?[1-9]|1\\d|2[0-4]", 1, 2];
    case "hh": return ["0[1-9]|1[0-2]", 2, 2];
    case "h": return ["0?[1-9]|1[0-2]", 1, 2];
    case "mm": case "ss": return ["[0-5]\\d", 2, 2];
    case "m": case "s": return ["[0-5]?\\d", 1, 2];
    case "A": case "a": return ["AM|PM|am|pm", 2, 2];
    case "Z": case "ZZ": return ["[+-]\\d\\d:?\\d\\d", 5, 6];
    default: return tok.length === 2 ? ["\\d{2}", 2, 2] : ["\\d{1,2}", 1, 2];
  }
}

/** So many ways to share out one name's characters, and it is given up: only a format of many short tokens in a row gets there. */
const MOST_READINGS = 5000;

/**
 * Reads names written in a format, for telling daily notes apart and putting
 * them in order. A name is that day's only if every date part agrees with it:
 * the year in `YYYY/MM/YYYY-MM-DD` both times, the weekday, the week number.
 * The day is a time stamp's (X, x) when the format has one, at the offset
 * beside it (Z) or else here where this is run; else the day of the year's
 * (DDDD); else the month's and the day's.
 *
 * A format without gaps (`YYYY-DDDHmm`) can be read in more than one way. Every
 * way is looked at, and those the format would write itself count before those
 * with a leading zero, or an hour that is not the stamp's here. When they still
 * name different days, the name is no day's: a note must not stand in for
 * another's. A vault is synced between time zones, so an offset in a name is the
 * one it was written at, and proves nothing about the day.
 */
export function dateNamePattern(format: string): NamePattern {
  let pattern = patterns.get(format);
  if (!pattern) {
    if (patterns.size > 32) patterns.clear();
    patterns.set(format, (pattern = buildPattern(format)));
  }
  return pattern;
}

function buildPattern(written: string): NamePattern {
  const format = expand(written);
  // The tokens in order, and the format's pieces: a token's place among them, or text kept as it is.
  const tokens: string[] = [];
  const pieces: (string | number)[] = [];
  let last = 0;
  for (const m of format.matchAll(TOKENS)) {
    if (m.index! > last) pieces.push(format.slice(last, m.index));
    last = m.index! + m[0].length;
    if (m[1] !== undefined) pieces.push(m[1]);
    else pieces.push(tokens.push(m[0]) - 1);
  }
  if (last < format.length) pieces.push(format.slice(last));
  const texts = tokens.map(tokenText);
  // Most names among a vault's are no daily notes: one look at the whole says so.
  const whole = new RegExp(`^${pieces.map((p) => (typeof p === "string" ? escape(p) : `(?:${texts[p][0]})`)).join("")}$`);
  const single = texts.map(([pattern]) => new RegExp(`^(?:${pattern})$`));

  const at = (is: RegExp) => tokens.findIndex((t) => is.test(t));
  const yearAt = at(YEAR_TOKEN);
  const monthAt = at(/^M(?:M|o|MM|MMM)?$/);
  const dayAt = at(/^D[Do]?$/);
  const monthNumber = /^M(?:M|o)?$/.test(tokens[monthAt] ?? "");
  const yearDayAt = at(/^DDD/);
  const stampAt = at(STAMP);
  const zoneAt = at(/^ZZ?$/);
  const timed = at(TIME_TOKEN) >= 0;
  // A month's note with a time in its name is not the first of the month's. (Without a time its one path is found as it is.)
  const namesDays = stampAt >= 0 || (yearAt >= 0 && (!timed || yearDayAt >= 0 || (monthAt >= 0 && dayAt >= 0)));
  // What else has to agree with the day: a repeat of the year, month or day
  // token must be the same value; anything else is written out and compared.
  // The year, month and day themselves are proven by the calendar check below,
  // unless a stamp or the day of the year named the day.
  // Do's suffix must match. M, D, W and w are compared in partAgrees.
  const checks: [at: number, same: number][] = [];
  tokens.forEach((tok, i) => {
    if (TIME_TOKEN.test(tok)) return;
    const first = tokens.indexOf(tok);
    const byMonth = stampAt < 0 && yearDayAt < 0;
    if (i === (stampAt < 0 ? yearAt : stampAt) || (byMonth && ((i === monthAt && tok !== "M" && tok !== "Mo") || (i === dayAt && tok === "DD")))) return;
    checks.push([i, first < i && (first === yearAt || first === monthAt || first === dayAt) ? first : -1]);
  });

  return { parse, doubt };

  /** Every way to share out the characters of a name among the tokens, one after the other. False when there were too many to look at. */
  function readings(name: string, visit: (got: string[]) => void): boolean {
    let left = MOST_READINGS;
    const got: string[] = [];
    const read = (piece: number, from: number) => {
      if (--left < 0) return;
      if (piece === pieces.length) {
        if (from === name.length) visit(got);
        return;
      }
      const p = pieces[piece];
      if (typeof p === "string") {
        if (name.startsWith(p, from)) read(piece + 1, from + p.length);
        return;
      }
      for (let n = texts[p][1]; n <= texts[p][2] && from + n <= name.length; n++) {
        got[p] = name.slice(from, from + n);
        if (single[p].test(got[p])) read(piece + 1, from + n);
      }
    };
    read(0, 0);
    return left >= 0;
  }

  function parse(name: string): number | null {
    if (!namesDays || !whole.test(name)) return null;
    const exact = new Set<number>(), near = new Set<number>();
    const all = readings(name, (got) => {
      const day = dayOf(got);
      if (day) (canWrite(got, day, name) ? exact : near).add(day.getTime());
    });
    const days = exact.size ? exact : near;
    return all && days.size === 1 ? midnightHere(clockOf(new Date([...days][0]), 0)) : null;
  }

  function doubt(date: Date): Clock | "undated" | null {
    const name = formatDate(date, written), today = dayOfClock(date);
    /** `day` writes every date token as `got` has it. */
    const writes = (day: Clock, got: string[]) =>
      tokens.every((tok, i) => TIME_TOKEN.test(tok) || (STAMP.test(tok) ? stampDay(got, i)?.getTime() === day.getTime() : formatToken(day, tok) === got[i]));
    let other: Clock | null = null;
    const all = readings(name, (got) => {
      // Read as this day's own date it is this day's, and that of any day the format does not tell from it.
      if (other || writes(today, got)) return;
      other = daysNear(got, today).find((day) => writes(day, got) && canWrite(got, day, name)) ?? null;
    });
    if (other) return other;
    const own = tokens.map((tok) => formatToken(date, tok));
    // Within the year: the same date in another year (`MM-DD HHmm`) is what the format says.
    const undated = timed && stampAt < 0 && daysNear(own, today).some((day) => day.getTime() !== today.getTime() && Math.abs(day.getTime() - today.getTime()) < 300 * 86400000 && writes(day, own));
    return !all || undated ? "undated" : null;
  }

  /** The days one reading can be about: its stamp's, or all of its year and the weeks around it, in `date`'s century or year where it does not say. */
  function daysNear(got: string[], date: Clock): Clock[] {
    if (stampAt >= 0) return [stampDay(got, stampAt)].filter((day) => day !== null);
    const yearOf = [YEAR_TOKEN, /^(?:GGGG|gggg)$/, /^(?:YY|GG|gg)$/].map(at).find((i) => i >= 0);
    const year = yearOf === undefined ? date.getFullYear() : Number(got[yearOf]) + (got[yearOf].length === 2 ? Math.floor(date.getFullYear() / 100) * 100 : 0);
    return Array.from({ length: 380 }, (_, i) => dayOn(year, 0, i - 6));
  }

  /** The day one reading names, or null when its parts do not agree. */
  function dayOf(got: string[]): Clock | null {
    const date = stampAt >= 0 ? stampDay(got, stampAt) : namedDay(got);
    if (!date) return null;
    // Every other date part as that day writes it ("2026/09/2026-10-03" is not 3 October).
    for (const [i, same] of checks) {
      const tok = tokens[i];
      if (STAMP.test(tok) ? stampDay(got, i)?.getTime() !== date.getTime() : !partAgrees(got[i], same < 0 ? formatToken(date, tok) : got[same], tok)) return null;
    }
    return date;
  }

  function namedDay(got: string[]): Clock | null {
    const y = Number(got[yearAt]);
    const mo = monthAt < 0 || yearDayAt >= 0 ? 0 : monthNumber ? parseInt(got[monthAt], 10) - 1 : MONTHS.findIndex((n) => n.startsWith(got[monthAt]));
    const d = yearDayAt >= 0 ? parseInt(got[yearDayAt], 10) : dayAt < 0 ? 1 : parseInt(got[dayAt], 10);
    // 2026-02-29 rolls to 1 March and 2026-13-40 into 2027. A daily
    // note name has to be that calendar day, or it is not one.
    const date = dayOn(y, mo, d);
    if (date.getFullYear() !== y || (yearDayAt < 0 && (date.getMonth() !== mo || date.getDate() !== d))) return null;
    return date;
  }

  /**
   * The format writes `name`, read as `got`, at some time of `day`, in the zone the name says or in any if it says
   * none. What a name leaves open about the time is tried rather than taken to be midnight, which writes AM.
   */
  function canWrite(got: string[], day: Clock, name: string): boolean {
    return clocksOf(got, day).some((clock) => formatDate(clock, written) === name);
  }

  /** What the clock can have shown on `day` when one reading was written; not all of them need write its name. */
  function clocksOf(got: string[], day: Clock): Clock[] {
    const value = (is: RegExp) => { const i = at(is); return i < 0 ? null : got[i]; };
    const fraction = tokens.reduce((most, t, i) => (t[0] === "S" && got[i].length > most.length ? got[i] : most), "");
    const ms = Number(fraction.slice(0, 3).padEnd(3, "0")), ahead = aheadOf(got);
    if (stampAt >= 0) {
      const x = value(/^x$/), time = x !== null ? Number(x) : Number(value(/^X$/)) * 1000 + ms;
      return [ahead === null ? new Date(time) : clockOf(new Date(time + ahead * 60000), ahead)];
    }
    const h24 = value(/^(?:HH?|kk?)$/), h12 = value(/^hh?$/);
    const hours = h24 !== null ? [Number(h24) % 24]
      : h12 !== null ? [Number(h12) % 12, (Number(h12) % 12) + 12]
      : value(/^[Aa]$/) !== null ? [0, 12] : [0];
    const minute = Number(value(/^mm?$/) ?? 0), second = Number(value(/^ss?$/) ?? 0);
    return hours.map((hour) => clockOf(new Date(Date.UTC(day.getFullYear(), day.getMonth(), day.getDate(), hour, minute, second, ms)), ahead ?? 0));
  }

  /** The minutes ahead of UTC a name says it was written at, or null when it does not. */
  function aheadOf(got: string[]): number | null {
    const [, sign, hours, minutes] = /^([+-])(\d\d):?(\d\d)$/.exec(got[zoneAt] ?? "") ?? [];
    return sign ? (sign === "-" ? -1 : 1) * (Number(hours) * 60 + Number(minutes)) : null;
  }

  /** The day the time stamp at `i` fell on where it was written, or here when the name has no offset; null when it is no time at all. */
  function stampDay(got: string[], i: number): Clock | null {
    const time = Number(got[i]) * (tokens[i] === "X" ? 1000 : 1), ahead = aheadOf(got);
    const on: Clock = ahead === null ? new Date(time) : clockOf(new Date(time + ahead * 60000), ahead);
    return Number.isNaN(on.getTime()) ? null : dayOfClock(on);
  }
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
 * Null when that day has no note yet, and the caller writes the strict path,
 * if `dailyNoteClash` has nothing against it: a file there that may be another
 * day's is not returned.
 */
export function existingDailyNote(paths: Iterable<string>, date: Date, daily: { folder: string; format: string }): string | null {
  const all = [...paths];
  const strict = dailyNotePath(date, daily).toLowerCase();
  const exact = all.find((path) => path.toLowerCase() === strict);
  if (exact && !dailyNoteClash(all, date, daily)) return exact;
  const day = new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime();
  return dailyNoteList(all, daily).find((n) => n.time === day)?.path ?? null;
}

/**
 * Why the path `date`'s note would have can't be opened or made as that day's:
 * the format writes it for an `other` day too (`2026-12134` in `YYYY-DDDHmm` is
 * 12 January 1:34 and 1 January 21:34), whether a file is there or not; or one
 * is there (`paths`) and its name has a time but no day. Null when it can.
 */
export function dailyNoteClash(paths: Iterable<string>, date: Date, daily: { folder: string; format: string }): { path: string; other: Clock | null } | null {
  const doubt = dateNamePattern(dailyParts(daily.folder, daily.format).format).doubt(date);
  if (!doubt) return null;
  const path = dailyNotePath(date, daily);
  if (doubt !== "undated") return { path, other: doubt };
  for (const there of paths) if (there.toLowerCase() === path.toLowerCase()) return { path, other: null };
  return null;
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
