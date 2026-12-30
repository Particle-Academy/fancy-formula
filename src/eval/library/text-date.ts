/** Text (CONCATENATE, CONCAT, LEN, TEXT) and date functions. */
import { trimRight } from "../../trim";
import { asciiUpper } from "../../bytes";
import { addMonths, civil, dateParts, foldSerial, fromParts } from "../../dates";
import { general, roundTo, toFixedExact } from "../../decimal";
import { ErrorValue, toNumber, toText } from "../../value/values";
import { scalarOf, scalarsOf } from "../args";
import type { Eager } from "./index";

/** Joins every argument; a range contributes every cell, row-major. The first error wins (H-20). */
export const concatenate: Eager = (e, args) => {
  let out = "";
  for (const arg of args) {
    for (const v of scalarsOf(arg)) {
      const t = toText(v);
      if (t instanceof ErrorValue) return t;
      out += t;
    }
    e.budget.text(out.length);
  }
  return out;
};

/** LEN in UTF-16 code units (HYPOTHESIS H-15). */
export const len: Eager = (_, [v]) => {
  const t = toText(scalarOf(v));
  return t instanceof ErrorValue ? t : t.length;
};

/**
 * TEXT(value, format) for number, percent, date and time codes. Unsupported
 * codes return #VALUE!, never a guessed format. Numeric rounding uses the
 * decimal-string algorithm (H-05).
 */
export const text: Eager = (e, args) => {
  const value = scalarOf(args[0]);
  const format = toText(scalarOf(args[1]));
  if (value instanceof ErrorValue) return value;
  if (format instanceof ErrorValue) return format;
  const x = toNumber(value);
  if (x instanceof ErrorValue) return typeof value === "string" ? value : x;
  let out = numberFormat(x, format);
  if (out === null) out = dateFormat(e, x, format);
  if (out === null) {
    return ErrorValue.value(
      `The format "${format}" is not a number or percent format; other TEXT formats arrive in a later slice.`,
    );
  }
  if (typeof out === "string") e.budget.text(out.length);
  return out;
};

/** Date/time TEXT codes share the serial calendar, including negative days. */
function dateFormat(e: Parameters<Eager>[0], value: number, format: string): string | ErrorValue | null {
  const all = sections(format);
  if (all === null) return null;
  const section = all[value < 0 && all.length > 1 ? 1 : value === 0 && all.length > 2 ? 2 : 0];
  const unquoted = section.replace(/"[^"]*"|\\./gu, "");
  if (!/[ymdhs]/i.test(unquoted)) return null;
  let day = Math.floor(value);
  if (day >= 2 ** 63 || day < -(2 ** 63)) return ErrorValue.num("The date is out of range.");
  let seconds = Math.floor((value - day) * 86400 + 0.5);
  if (seconds === 86400) { day++; seconds = 0; }
  const at = foldSerial(day);
  if (at === null) return ErrorValue.num("The date is out of range.");
  const [firstYear, month, date] = civil(at.day);
  const year = BigInt(firstYear) + at.cycles * 400n;
  const week = ((at.day + 6) % 7 + 7) % 7;
  const months = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
  const weekdays = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
  const tokens = section.match(/"[^"]*"|\\.|AM\/PM|y+|m+|d+|h+|s+|./giu) ?? [];
  const twelve = /AM\/PM/i.test(unquoted);
  let last = "";
  let out = "";
  for (let i = 0; i < tokens.length; i++) {
    e.budget.step();
    const token = tokens[i];
    const lower = token.toLowerCase();
    const n = token.length;
    let piece: string;
    if (token[0] === '"') piece = token.slice(1, -1);
    else if (token[0] === "\\") piece = token.slice(1);
    else if (lower === "am/pm") piece = seconds < 43200 ? "AM" : "PM";
    else if (/^[ymdhs]+$/.test(lower)) {
      const field = lower[0];
      let next = "";
      for (let j = i + 1; j < tokens.length; j++) {
        if (/^[ymdhs]+$/i.test(tokens[j])) { next = tokens[j][0].toLowerCase(); break; }
      }
      const minute = field === "m" && n < 3 && (last === "h" || next === "s");
      const hour = Math.floor(seconds / 3600);
      switch (field) {
        case "y": piece = n <= 2 ? String((year % 100n + 100n) % 100n).padStart(2, "0") : String(year).padStart(n, "0"); break;
        case "m": piece = minute ? String(Math.floor(seconds % 3600 / 60)) : n >= 3 ? n === 3 ? months[month - 1].slice(0, 3) : n === 5 ? months[month - 1][0] : months[month - 1] : String(month); break;
        case "d": piece = n >= 3 ? n === 3 ? weekdays[week].slice(0, 3) : weekdays[week] : String(date); break;
        case "h": piece = String(twelve ? (hour + 11) % 12 + 1 : hour); break;
        default: piece = String(seconds % 60);
      }
      if (n === 2 && field !== "y") piece = piece.padStart(2, "0");
      last = field;
    } else if (/[a-zA-Z\[\]@?*_]/.test(token)) return null;
    else piece = token;
    e.budget.text(out.length + piece.length);
    out += piece;
  }
  return out;
}

/** Most decimals the reference prints; a longer pattern shows no more. */
const MAX_DECIMALS = 53;

/** A number rendered with a number or percent format code; null for any other code. */
export function numberFormat(x: number, format: string): string | ErrorValue | null {
  if (asciiUpper(format) === "GENERAL" || format === "") return general(x);
  const all = sections(format);
  if (all === null) return null;
  // The second section is for negatives and writes its own sign; the third is for zero.
  const ownSign = x < 0 && all.length >= 2;
  const section = ownSign ? all[1] : x === 0 && all.length >= 3 ? all[2] : all[0];
  const parsed = parseSection(section);
  if (parsed === null) return null;
  const { prefix, whole, fraction, suffix, percents, grouping } = parsed;
  if (whole === "" && fraction === "" && percents === 0) return prefix + suffix;

  const rounded = roundTo(Math.abs(x) * 100 ** percents, fraction.length);
  if (!Number.isFinite(rounded)) return ErrorValue.num("The number is too large to format.");
  const digits = toFixedExact(rounded, Math.min(fraction.length, MAX_DECIMALS));
  const [int, decimals = ""] = digits.split(".");

  let shown = int.replace(/^0+/, "").padStart(whole.replaceAll("#", "").length, "0");
  if (grouping) {
    const groups: string[] = [];
    for (let i = shown.length; i > 0; i -= 3) groups.unshift(shown.slice(Math.max(0, i - 3), i));
    shown = groups.join(",");
  }
  const least = trimRight(fraction, "#").length;
  let end = decimals.length;
  while (end > least && decimals[end - 1] === "0") end--;
  const point = fraction !== "" && (end > 0 || section.includes("."));
  const sign = x < 0 && !ownSign && rounded !== 0 ? "-" : "";
  return `${sign}${prefix}${shown}${point ? `.${decimals.slice(0, end)}` : ""}${suffix}`;
}

/** The `;`-separated sections; null for an unterminated quote or more than four. */
function sections(format: string): string[] | null {
  const out = [""];
  for (let i = 0; i < format.length; i++) {
    let end = i + 1;
    if (format[i] === '"') {
      const quote = format.indexOf('"', i + 1);
      if (quote < 0) return null;
      end = quote + 1;
    } else if (format[i] === "\\") end = i + 2;
    else if (format[i] === ";") {
      out.push("");
      continue;
    }
    out[out.length - 1] += format.slice(i, end);
    i = end - 1;
  }
  return out.length > 4 ? null : out;
}

interface Section {
  prefix: string;
  /** Integer and fraction placeholders, `0` and `#`. */
  whole: string;
  fraction: string;
  suffix: string;
  percents: number;
  grouping: boolean;
}

/** Null for a code outside number and percent formats. */
function parseSection(section: string): Section | null {
  const out: Section = { prefix: "", whole: "", fraction: "", suffix: "", percents: 0, grouping: false };
  let inFraction = false;
  let seenDigit = false;
  for (let i = 0; i < section.length; i++) {
    const ch = section[i];
    let literal = ch;
    if (ch === "0" || ch === "#") {
      out[inFraction ? "fraction" : "whole"] += ch;
      seenDigit = true;
      continue;
    }
    if (ch === ".") {
      if (inFraction) return null;
      inFraction = seenDigit = true;
      continue;
    }
    if (ch === ",") {
      if (seenDigit && !inFraction) out.grouping = true;
      continue;
    }
    if (ch === '"') {
      const end = section.indexOf('"', i + 1);
      literal = section.slice(i + 1, end);
      i = end;
    } else if (ch === "\\") literal = section[++i] ?? "";
    else if (ch === "%") out.percents++;
    // Dates, times, text, padding and conditions: a later slice.
    else if (/[A-Za-z@?*_[]/.test(ch)) return null;
    out[seenDigit ? "suffix" : "prefix"] += literal;
  }
  return out;
}

// -------------------------------------------------------------------- dates

/**
 * DATE(y, m, d): arguments truncated; a year in 0..1899 has 1900 added; a year
 * below 0 or from 10000 is #NUM! (H-08); month and day overflow roll over; no
 * 1900 leap-year bug (H-06).
 */
export const date: Eager = (e, args) => {
  const parts: number[] = [];
  for (const k of [0, 1, 2]) {
    const x = e.integer(args[k]);
    if (x instanceof ErrorValue) return x;
    parts.push(x);
  }
  const [y, m, d] = parts;
  if (y < 0 || y >= 10000) return ErrorValue.num(`DATE year ${y} is outside 0..9999.`);
  const serial = fromParts(y < 1900 ? y + 1900 : y, m, d);
  return serial < 0 ? ErrorValue.num("DATE is before 1899-12-30.") : serial;
};

const outOfRange = (): ErrorValue => ErrorValue.num("The date is out of range.");

/** YEAR / MONTH / DAY of a serial. A negative serial is #NUM! (H-07). */
export const datePart =
  (part: 0 | 1 | 2): Eager =>
  (e, args) => {
    const x = e.number(args[0]);
    if (x instanceof ErrorValue) return x;
    if (x < 0) return ErrorValue.num("A date serial cannot be negative.");
    return dateParts(x)?.[part] ?? outOfRange();
  };

/** EDATE / EOMONTH(start, months): the day clamps to the target month's end. */
export const shiftMonths =
  (endOfMonth: boolean): Eager =>
  (e, args) => {
    const start = e.number(args[0]);
    if (start instanceof ErrorValue) return start;
    const months = e.integer(args[1]);
    if (months instanceof ErrorValue) return months;
    if (start < 0) return ErrorValue.num("A date serial cannot be negative.");
    const serial = addMonths(start, months, endOfMonth);
    if (serial === null) return outOfRange();
    return serial < 0 ? ErrorValue.num("The date is before 1899-12-30.") : serial;
  };

/** TODAY / NOW from the HOST clock; check() refuses them without one. */
export const clock =
  (read: (serial: number) => number): Eager =>
  (e) => {
    const serial = e.readClock();
    return serial === null ? ErrorValue.value("No host clock.") : read(serial);
  };
