/** Scalar text functions; output growth and matching share the evaluation budget. */
import { trimBoth } from "../../trim";
import { roundTo, scientific } from "../../decimal";
import { ErrorValue, toBool, toNumber, toText } from "../../value/values";
import { scalarOf, scalarsOf } from "../args";
import { sameLetter } from "../criteria";
import type { Eager } from "./index";

/** Captured spreadsheet semantics, distinct from a tighter host text budget. */
const REPT_TEXT_CEILING = 50_000;

export const join: Eager = (e, args) => {
  const delimiter = toText(scalarOf(args[0]));
  const ignore = toBool(scalarOf(args[1]));
  if (delimiter instanceof ErrorValue) return delimiter;
  if (ignore instanceof ErrorValue) return ignore;
  let out = "";
  let length = 0;
  let joined = false;
  for (const arg of args.slice(2)) {
    for (const value of scalarsOf(arg)) {
      e.budget.step();
      const text = toText(value);
      if (text instanceof ErrorValue) return text;
      if (ignore && text === "") continue;
      length += text.length + (joined ? delimiter.length : 0);
      e.budget.text(length);
      out += (joined ? delimiter : "") + text;
      joined = true;
    }
  }
  return out;
};

export const repeat: Eager = (e, args) => {
  const text = toText(scalarOf(args[0]));
  const raw = toNumber(scalarOf(args[1]));
  if (text instanceof ErrorValue) return text;
  if (raw instanceof ErrorValue) return raw;
  if (raw < 0) return ErrorValue.value("REPT requires a non-negative count.");
  const count = Math.floor(raw);
  if (text.length === 0 || count === 0) return "";
  if (count > Math.floor(REPT_TEXT_CEILING / text.length)) {
    return ErrorValue.value("REPT cannot produce more than 50000 UTF-16 units.");
  }
  const length = text.length * count;
  e.budget.text(length);
  e.budget.step(length);
  return text.repeat(count);
};

export const slice = (kind: "LEFT" | "RIGHT" | "MID"): Eager => (e, args) => {
  const text = toText(scalarOf(args[0]));
  const position = toNumber(scalarOf(args[1] ?? 1));
  const count = kind === "MID" ? toNumber(scalarOf(args[2])) : position;
  if (text instanceof ErrorValue) return text;
  if (position instanceof ErrorValue) return position;
  if (count instanceof ErrorValue) return count;
  if (kind === "MID" && position < 1) return ErrorValue.num("MID requires a positive starting position.");
  if (count < 0) return ErrorValue.value("A text slice requires a non-negative count.");
  const take = Math.min(Math.floor(count), text.length);
  const from = kind === "LEFT" ? 0 : kind === "RIGHT" ? text.length - take : Math.min(Math.floor(position) - 1, text.length);
  e.budget.step(text.length);
  let out = text.slice(from, from + take);
  if (out.charCodeAt(0) >= 0xdc00 && out.charCodeAt(0) <= 0xdfff) out = "?" + out.slice(1);
  const last = out.charCodeAt(out.length - 1);
  if (last >= 0xd800 && last <= 0xdbff) out = out.slice(0, -1) + "?";
  return out;
};

export const letterCase = (kind: "UPPER" | "LOWER" | "PROPER" | "TRIM"): Eager => (e, args) => {
  const text = toText(scalarOf(args[0]));
  if (text instanceof ErrorValue) return text;
  const out = kind === "UPPER" ? text.toUpperCase() : kind === "LOWER" ? text.toLowerCase()
    : kind === "TRIM" ? trimBoth(text, " \t\r\n\0\v").replace(/[ \t\r\n\v\f]+/g, " ")
    : text.toLowerCase().replace(/(^|[^\p{L}])(\p{L})/gu, (_, prefix: string, letter: string) => prefix + letter.toUpperCase());
  e.budget.text(out.length);
  e.budget.step(text.length);
  return out;
};

export const substitute: Eager = (e, args) => {
  const strings: string[] = [];
  for (const arg of args.slice(0, 3)) {
    const value = toText(scalarOf(arg));
    if (value instanceof ErrorValue) return value;
    strings.push(value);
  }
  const [source, old, replacement] = strings;
  const raw = toNumber(scalarOf(args[3] ?? 0));
  if (raw instanceof ErrorValue) return raw;
  if (raw < 0) return ErrorValue.value("SUBSTITUTE requires a non-negative occurrence.");
  const wanted = Math.floor(raw);
  if (old === "") return source;
  let count = 0;
  let offset = 0;
  let selected: number | null = null;
  for (;;) {
    const at = source.indexOf(old, offset);
    if (at < 0) break;
    e.budget.step();
    count++;
    if (count === wanted) selected = at;
    offset = at + old.length;
  }
  const changes = wanted === 0 ? count : selected === null ? 0 : 1;
  e.budget.text(source.length + changes * (replacement.length - old.length));
  if (wanted === 0) return source.replaceAll(old, () => replacement);
  return selected === null ? source : source.slice(0, selected) + replacement + source.slice(selected + old.length);
};

export const exact: Eager = (_, args) => {
  const left = toText(scalarOf(args[0]));
  const right = toText(scalarOf(args[1]));
  return left instanceof ErrorValue ? left : right instanceof ErrorValue ? right : left === right;
};

export const character: Eager = (e, args) => {
  const raw = toNumber(scalarOf(args[0]));
  if (raw instanceof ErrorValue) return raw;
  const code = Math.floor(raw);
  if (code < 0 || code > 0x10ffff || (code >= 0xd800 && code <= 0xdfff)) {
    return ErrorValue.value("CHAR requires a Unicode scalar value.");
  }
  const text = String.fromCodePoint(code);
  e.budget.text(text.length);
  return text;
};

export const fixed = (dollar: boolean): Eager => (e, args) => {
  const x = toNumber(scalarOf(args[0]));
  const raw = toNumber(scalarOf(args[1] ?? 2));
  const plain = dollar ? false : toBool(scalarOf(args[2] ?? false));
  if (x instanceof ErrorValue) return x;
  if (raw instanceof ErrorValue) return raw;
  if (plain instanceof ErrorValue) return plain;
  const places = Math.trunc(raw);
  if (places > 0) e.budget.text(places + 2);
  const rounded = places < -309 ? 0 : roundTo(x, places);
  if (!Number.isFinite(rounded)) return ErrorValue.num("The number is too large to format.");
  const [digits, exponent] = rounded === 0 ? ["0".repeat(15), 0] as const : scientific(Math.abs(rounded), 15);
  const before = rounded === 0 ? 1 : exponent + 1;
  const precision = Math.max(0, places);
  const wholeLength = Math.max(1, before);
  const length = wholeLength + (precision > 0 ? 1 + precision : 0)
    + (plain ? 0 : Math.floor((wholeLength - 1) / 3)) + (rounded < 0 ? 1 : 0) + (dollar ? 1 : 0);
  e.budget.text(length);
  let whole = before <= 0 ? "0" : digits.padEnd(before, "0").slice(0, before);
  const tail = before < 0 ? "0".repeat(-before) + digits : digits.slice(before);
  const fraction = tail.padEnd(precision, "0").slice(0, precision);
  if (!plain) whole = whole.replace(/(?<=\d)(?=(?:\d{3})+$)/g, ",");
  return (rounded < 0 ? "-" : "") + (dollar ? "$" : "") + whole + (precision > 0 ? "." + fraction : "");
};

export const find = (search: boolean): Eager => (e, args) => {
  const needle = toText(scalarOf(args[0]));
  const text = toText(scalarOf(args[1]));
  const raw = toNumber(scalarOf(args[2] ?? 1));
  if (needle instanceof ErrorValue) return needle;
  if (text instanceof ErrorValue) return text;
  if (raw instanceof ErrorValue) return raw;
  if (raw < 1 || raw > text.length + 1) return ErrorValue.value("The text search starts outside the text.");
  const from = Math.floor(raw) - 1;
  if (!search) {
    e.budget.step(text.length + needle.length);
    const at = text.indexOf(needle, from);
    return at < 0 ? ErrorValue.value("The search text was not found.") : at + 1;
  }
  const pattern: ["literal" | "star" | "one", number][] = [];
  for (let i = 0; i < needle.length; i++) {
    const unit = needle.charCodeAt(i);
    if (unit === 126 && [42, 63, 126].includes(needle.charCodeAt(i + 1))) {
      pattern.push(["literal", needle.charCodeAt(++i)]);
    } else pattern.push([unit === 42 ? "star" : unit === 63 ? "one" : "literal", unit]);
  }
  for (let begin = from; begin <= text.length; begin++) {
    e.budget.step();
    let g = 0;
    let t = begin;
    let star = -1;
    let resume = begin;
    while (t < text.length && g < pattern.length) {
      e.budget.step();
      const [kind, unit] = pattern[g];
      if (kind === "star") {
        star = g++;
        resume = t;
      } else if (kind === "one" || sameTextUnit(unit, text.charCodeAt(t))) {
        g++;
        t++;
      } else if (star >= 0) {
        g = star + 1;
        t = ++resume;
      } else break;
    }
    while (pattern[g]?.[0] === "star") {
      e.budget.step();
      g++;
    }
    if (g === pattern.length) return begin + 1;
  }
  return ErrorValue.value("The search text was not found.");
};

function sameTextUnit(left: number, right: number): boolean {
  if (left === right) return true;
  if ((left >= 0xd800 && left <= 0xdfff) || (right >= 0xd800 && right <= 0xdfff)) return false;
  return sameLetter(String.fromCharCode(left), String.fromCharCode(right));
}
