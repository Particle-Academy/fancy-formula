/**
 * Tokens of the US-locale formula grammar (SPEC.md sections 3.1 and 3.2).
 *
 * The scan runs over the formula's BYTE STRING (one character per UTF-8 byte),
 * so every offset is a byte offset without a conversion table, and every
 * character class below is ASCII by construction. Text is decoded back when a
 * token carries it.
 *
 * A reference is ONE token: `Sheet!A1`, `'My Sheet'!A1:B2`, `A:A`, `1:1`. That
 * keeps `:` out of the operator table, so nothing but a reference can be built
 * with it, and a DDE form such as `=cmd|' /C calc'!A0` dies at `|`.
 */
import { asciiUpper, fromByteString, toByteString } from "../bytes";
import { FormulaError } from "../errors";
import type { RefShape } from "./ast";

export type Token = { at: number; end: number } & (
  | { type: "number" | "string" | "error" | "ident" | "op"; value: string }
  | { type: "ref"; value: RefShape }
  | { type: "eof" }
);

/** Longest first. */
const OPS = ["<>", "<=", ">=", "+", "-", "*", "/", "^", "&", "%", "=", "<", ">", "(", ")", ",", ";", "{", "}"];

const ERROR_LITERALS = ["#N/A", "#DIV/0!", "#VALUE!", "#REF!", "#NAME?", "#NUM!", "#NULL!", "#ERROR!"];

const NUMBER = /(?:[0-9]+(?:\.[0-9]*)?|\.[0-9]+)(?:[eE][+-]?[0-9]+)?/y;
const IDENT = /[A-Za-z_][A-Za-z0-9_.]*/y;
const QUOTED_SHEET = /'((?:[^']|'')+)'!/y;
const SHEET = /([A-Za-z_][A-Za-z0-9_]*)!/y;

const CELL = String.raw`\$?[A-Za-z]{1,3}\$?[0-9]+`;
const COL = String.raw`\$?[A-Za-z]{1,3}`;
const ROW = String.raw`\$?[0-9]+`;
// The end must not run on into an identifier or a call: `LOG10(` is a
// function, and `A1B` is not a cell.
const TAIL = "(?![A-Za-z0-9_.(!])";
const FORMS: [RefShape["kind"], RegExp][] = [
  ["range", new RegExp(`(${CELL}):(${CELL})${TAIL}`, "y")],
  ["cols", new RegExp(`(${COL}):(${COL})${TAIL}`, "y")],
  ["rows", new RegExp(`(${ROW}):(${ROW})${TAIL}`, "y")],
  ["cell", new RegExp(`(${CELL})${TAIL}`, "y")],
];

function matchAt(pattern: RegExp, bytes: string, at: number): RegExpExecArray | null {
  pattern.lastIndex = at;
  return pattern.exec(bytes);
}

export function tokenize(source: string): Token[] {
  const bytes = toByteString(source);
  const fail = (reason: string, at: number): never => {
    throw new FormulaError(reason, source, at);
  };
  const tokens: Token[] = [];
  let i = bytes[0] === "=" ? 1 : 0;

  while (i < bytes.length) {
    const c = bytes[i];
    if (c === " " || c === "\t" || c === "\n" || c === "\r") {
      i++;
      continue;
    }
    const token =
      c === '"'
        ? readString(bytes, i, fail)
        : c === "#"
          ? readError(bytes, i, fail)
          : (readReference(bytes, i, fail) ?? readWord(bytes, i) ?? readOperator(bytes, i));
    if (token === null) {
      // The whole character, not the first byte of it.
      let end = i + 1;
      while (end < bytes.length && (bytes.charCodeAt(end) & 0xc0) === 0x80) end++;
      return fail(`Unexpected '${fromByteString(bytes.slice(i, end))}'`, i);
    }
    tokens.push(token);
    i = token.end;
  }

  tokens.push({ type: "eof", at: bytes.length, end: bytes.length });
  return tokens;
}

type Fail = (reason: string, at: number) => never;

function readWord(bytes: string, at: number): Token | null {
  const number = matchAt(NUMBER, bytes, at);
  if (number !== null) return { type: "number", value: number[0], at, end: at + number[0].length };
  const ident = matchAt(IDENT, bytes, at);
  return ident === null ? null : { type: "ident", value: ident[0], at, end: at + ident[0].length };
}

function readOperator(bytes: string, at: number): Token | null {
  const op = OPS.find((candidate) => bytes.startsWith(candidate, at));
  return op === undefined ? null : { type: "op", value: op, at, end: at + op.length };
}

function readString(bytes: string, at: number, fail: Fail): Token {
  let value = "";
  let from = at + 1;
  for (;;) {
    const quote = bytes.indexOf('"', from);
    if (quote < 0) return fail("Unterminated string", at);
    value += bytes.slice(from, quote);
    if (bytes[quote + 1] !== '"') return { type: "string", value: fromByteString(value), at, end: quote + 1 };
    value += '"';
    from = quote + 2;
  }
}

function readError(bytes: string, at: number, fail: Fail): Token {
  const rest = asciiUpper(bytes.slice(at, at + 8));
  const code = ERROR_LITERALS.find((literal) => rest.startsWith(literal));
  return code === undefined ? fail("Unexpected '#'", at) : { type: "error", value: code, at, end: at + code.length };
}

/** A reference at `at`, with or without a sheet, or null when there is none. */
function readReference(bytes: string, at: number, fail: Fail): Token | null {
  let sheet: string | null = null;
  let i = at;
  if (bytes[at] === "'") {
    const m = matchAt(QUOTED_SHEET, bytes, at);
    if (m === null) return fail("Malformed quoted sheet name", at);
    sheet = fromByteString(m[1].replaceAll("''", "'"));
    i += m[0].length;
  } else {
    const m = matchAt(SHEET, bytes, at);
    if (m !== null) {
      sheet = m[1];
      i += m[0].length;
    }
  }

  for (const [kind, pattern] of FORMS) {
    const m = matchAt(pattern, bytes, i);
    if (m === null) continue;
    const value = shape(kind, m[1], m[2], sheet) ?? fail("Malformed reference", at);
    return { type: "ref", value, at, end: i + m[0].length };
  }
  return sheet === null ? null : fail("A sheet name must be followed by a cell or range", i);
}

/** A row number no sheet reaches: the largest the 64-bit legs can hold. */
const MAX_ROW = 2 ** 63;

/** "$AB$12" => [12, 28]; a missing side is null. */
function coordinates(part: string): [row: number | null, column: number | null] {
  const text = asciiUpper(part.replaceAll("$", ""));
  const letters = /^[A-Z]*/.exec(text)![0];
  const digits = text.slice(letters.length);
  const row = digits === "" ? null : Math.min(Number(digits), MAX_ROW);
  return [row, letters === "" ? null : columnNumber(letters)];
}

/** "A" is 1, "AA" is 27. */
export function columnNumber(letters: string): number {
  let column = 0;
  for (const letter of asciiUpper(letters)) column = column * 26 + (letter.charCodeAt(0) - 64);
  return column;
}

/** The reference's coordinates with its corners in order (B5:A1 is A1:B5); null for row 0. */
function shape(kind: RefShape["kind"], a: string, b: string | undefined, sheet: string | null): RefShape | null {
  const text = asciiUpper(b === undefined ? a : `${a}:${b}`);
  let [r1, c1] = coordinates(a);
  let [r2, c2] = coordinates(b ?? a);
  if (r1 === 0 || r2 === 0) return null;
  if (r1 !== null && r2 !== null && r1 > r2) [r1, r2] = [r2, r1];
  if (c1 !== null && c2 !== null && c1 > c2) [c1, c2] = [c2, c1];
  return { kind, text, r1, c1, r2, c2, sheet };
}
