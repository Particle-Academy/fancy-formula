/**
 * Internal values, coercion (SPEC.md section 5) and the ONE comparator (6.4).
 *
 * Every row of the coercion table is numbered in SPEC.md; each function names
 * the hypothesis it implements, so a capture mismatch points at the line to
 * change.
 */
import { asciiUpper, compareBytes } from "../bytes";
import { daysInMonth, parseIso, serial } from "../dates";
import { general, snap } from "../decimal";
import type { Cell, ErrorCode, ScalarCell } from "../types";
import { Matrix } from "./matrix";

/**
 * The empty cell. Distinct from the empty TEXT "" (SPEC.md section 4): an
 * unbound cell, a null range cell, an omitted input.
 */
export const BLANK: unique symbol = Symbol("blank");
export type Blank = typeof BLANK;

export const ERROR_CODES: readonly ErrorCode[] = [
  "#N/A",
  "#DIV/0!",
  "#VALUE!",
  "#REF!",
  "#NAME?",
  "#NUM!",
  "#NULL!",
  "#ERROR!",
];

export function isErrorCode(v: unknown): v is ErrorCode {
  return (ERROR_CODES as readonly unknown[]).includes(v);
}

/**
 * A spreadsheet error: a VALUE in a result, never a diagnostic and never
 * thrown (SPEC.md section 2).
 */
export class ErrorValue {
  constructor(
    readonly code: ErrorCode,
    readonly detail = "",
  ) {}

  static na = (detail = ""): ErrorValue => new ErrorValue("#N/A", detail);
  static div0 = (detail = "Division by zero."): ErrorValue => new ErrorValue("#DIV/0!", detail);
  static value = (detail = ""): ErrorValue => new ErrorValue("#VALUE!", detail);
  static ref = (detail = ""): ErrorValue => new ErrorValue("#REF!", detail);
  static num = (detail = ""): ErrorValue => new ErrorValue("#NUM!", detail);
}

export type Scalar = number | string | boolean | Blank | ErrorValue;
export type Value = Scalar | Matrix;

/** Text is parsed (H-24), a boolean is 1 or 0, empty is 0, an error propagates. */
export function toNumber(v: Scalar): number | ErrorValue {
  if (typeof v === "number") return v;
  if (typeof v === "boolean") return v ? 1 : 0;
  if (v === BLANK) return 0;
  if (v instanceof ErrorValue) return v;
  // Empty TEXT reads as 0 in arithmetic (captured, C-0013: =1+"" is 1).
  if (v === "") return 0;
  return parseNumber(v) ?? ErrorValue.value(`"${v}" is text, and cannot be read as a number.`);
}

const ACCOUNTING = /^\(([^\n]*)\)$/;
const NUMBER = /^([+-]?)\$?((?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d*)?|\.\d+)(?:[eE]([+-]?\d+))?(%?)$/;

/** Strip leading and trailing characters of a set, as PHP's trim does (its set is not JavaScript's). */
function trimSet(text: string, set: string): string {
  let from = 0;
  let to = text.length;
  while (from < to && set.includes(text[from])) from++;
  while (to > from && set.includes(text[to - 1])) to--;
  return text.slice(from, to);
}

/**
 * Numeric text (HYPOTHESIS H-24): a plain decimal, an exponent, a trailing `%`,
 * thousands separators in groups of three, a leading `$`, an accounting `(5)`,
 * surrounding spaces, and an ISO or US date. Empty text is NOT a number. A
 * closed number grammar: text is never handed to the lexer.
 */
export function parseNumber(text: string): number | null {
  let t = trimSet(text, " \t\n\r");
  if (t === "") return null;
  const date = parseDateText(t);
  if (date !== null) return date;
  const accounting = ACCOUNTING.exec(t);
  if (accounting !== null) t = trimSet(accounting[1], " \t\n\r\0\x0b");
  const m = NUMBER.exec(t);
  if (m === null) return null;
  let x = Number(m[2].replaceAll(",", "") + (m[3] === undefined ? "" : `e${m[3]}`));
  if (m[4] === "%") x /= 100;
  if (m[1] === "-") x = -x;
  if (accounting !== null) x = -x;
  // `+ 0` turns a negative zero into zero.
  return Number.isFinite(x) ? x + 0 : null;
}

const US_DATE = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/;

/** `YYYY-MM-DD` or `M/D/YYYY` (en_US) as a serial; two-digit years wait on H-26. */
function parseDateText(t: string): number | null {
  const iso = parseIso(t, false);
  if (iso !== null) return iso;
  const m = US_DATE.exec(t);
  if (m === null) return null;
  const [month, day, year] = [Number(m[1]), Number(m[2]), Number(m[3])];
  const real = month >= 1 && month <= 12 && day >= 1 && day <= daysInMonth(year, month);
  return real ? serial(year, month, day) : null;
}

/** Numbers in the 15-digit general form (H-23). */
export function toText(v: Scalar): string | ErrorValue {
  if (typeof v === "string") return v;
  if (typeof v === "number") return general(v);
  if (typeof v === "boolean") return v ? "TRUE" : "FALSE";
  return v === BLANK ? "" : v;
}

/** The boolean a text spells, in any case, or null. */
export function boolText(text: string): boolean | null {
  const upper = asciiUpper(text);
  return upper === "TRUE" ? true : upper === "FALSE" ? false : null;
}

/** Text is a boolean only as "TRUE" or "FALSE" (H-18); every other text, "0" included, is #VALUE!. */
export function toBool(v: Scalar): boolean | ErrorValue {
  if (typeof v === "string") {
    return boolText(v) ?? ErrorValue.value(`"${v}" is text, and cannot be read as TRUE or FALSE.`);
  }
  if (typeof v === "boolean") return v;
  if (typeof v === "number") return v !== 0;
  return v === BLANK ? false : v;
}

const order = (a: number, b: number): number => (a < b ? -1 : a > b ? 1 : 0);

/** THE number comparator (SPEC.md 6.4): both sides at 15 significant digits. */
export function compareNumbers(a: number, b: number): number {
  return order(snap(a), snap(b));
}

/**
 * ORDER for an approximate (binary-search) lookup compares the raw doubles
 * (captured, L-0015). Exact equality still uses `compareNumbers`.
 */
export function compareOrder(a: Scalar, b: Scalar): number {
  return typeof a === "number" && typeof b === "number" ? order(a, b) : compare(a, b);
}

/** Case-insensitive, non-ASCII letters included (H-14), then code-point order. */
export function compareText(a: string, b: string): number {
  return compareBytes(fold(a), fold(b));
}

export function fold(text: string): string {
  return text.toLowerCase();
}

/** 0 number, 1 text, 2 boolean. */
export function kindRank(v: Scalar): 0 | 1 | 2 {
  return typeof v === "string" ? 1 : typeof v === "boolean" ? 2 : 0;
}

const blankLike = (other: Scalar): Scalar =>
  typeof other === "string" ? "" : typeof other === "boolean" ? false : 0;

/**
 * Order two non-error scalars for `<`, `=`, lookups and criteria: number, then
 * text, then boolean across kinds (H-13). An empty value is 0 against a number,
 * "" against text and FALSE against a boolean (H-19).
 */
export function compare(a: Scalar, b: Scalar): number {
  if (a === BLANK && b === BLANK) return 0;
  const x = a === BLANK ? blankLike(b) : a;
  const y = b === BLANK ? blankLike(a) : b;
  if (typeof x === "number" && typeof y === "number") return compareNumbers(x, y);
  if (typeof x === "string" && typeof y === "string") return compareText(x, y);
  if (typeof x === "boolean" && typeof y === "boolean") return order(Number(x), Number(y));
  return order(kindRank(x), kindRank(y));
}

/**
 * The identity behind engine equality: two scalars are the same exactly when
 * their identities are. Numbers at 15 digits, text folded, and no equality
 * across kinds. Null for an empty cell and an error, which equal nothing. A Set
 * of these replaces a scan over every earlier value.
 */
export function identity(v: Scalar): number | string | boolean | null {
  if (typeof v === "number") return snap(v);
  if (typeof v === "string") return fold(v);
  return typeof v === "boolean" ? v : null;
}

/** Engine equality with NO equality across kinds: the number 1 never equals the text "1". */
export function same(a: Scalar, b: Scalar): boolean {
  if (typeof a !== typeof b) return false;
  const x = identity(a);
  return x !== null && x === identity(b);
}

/** The exchange cell form of a scalar (SPEC.md section 4). */
export function scalarCell(v: Scalar): ScalarCell {
  if (typeof v === "number") return { t: "number", v: v === 0 ? 0 : v };
  if (typeof v === "string") return { t: "string", v };
  if (typeof v === "boolean") return { t: "bool", v };
  if (v === BLANK) return { t: "empty" };
  return v.detail === "" ? { t: "error", v: v.code } : { t: "error", v: v.code, detail: v.detail };
}

export function toCell(v: Value): Cell {
  return v instanceof Matrix ? { t: "array", rows: v.rows.map((row) => row.map(scalarCell)) } : scalarCell(v);
}

/** A plain JSON scalar for a trace's rowValues and bracket keys. */
export function toJson(v: Scalar): string | number | boolean | null {
  if (typeof v === "number") return v === 0 ? 0 : v;
  if (typeof v === "string" || typeof v === "boolean") return v;
  return v === BLANK ? null : v.code;
}
