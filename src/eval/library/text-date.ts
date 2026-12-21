/** Text (CONCATENATE, CONCAT, LEN, TEXT) and date functions. */
import { asciiUpper } from "../../bytes";
import { addMonths, dateParts, fromParts } from "../../dates";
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
 * TEXT(value, format) for NUMBER and PERCENT format codes. Date, time and other
 * codes arrive in a later slice and are a #VALUE! with a detail that says so,
 * never a guess. Rounding is the decimal-string algorithm (H-05).
 */
export const text: Eager = (e, args) => {
  const value = scalarOf(args[0]);
  const format = toText(scalarOf(args[1]));
  if (value instanceof ErrorValue) return value;
  if (format instanceof ErrorValue) return format;
  const x = toNumber(value);
  if (x instanceof ErrorValue) return typeof value === "string" ? value : x;
  const out = numberFormat(x, format);
  if (out === null) {
    return ErrorValue.value(
      `The format "${format}" is not a number or percent format; other TEXT formats arrive in a later slice.`,
    );
  }
  if (typeof out === "string") e.budget.text(out.length);
  return out;
};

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
  if (grouping) shown = shown.replace(/(?<=\d)(?=(?:\d{3})+$)/g, ",");
  const least = fraction.replace(/#+$/, "").length;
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
