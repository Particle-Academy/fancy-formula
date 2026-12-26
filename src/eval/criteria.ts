/**
 * A criteria string (SUMIF, COUNTIF, ...): the ONE place a string from an input
 * is interpreted (SPEC.md section 11.2), because that is Sheets semantics. A
 * closed grammar: an optional comparison operator and an operand, with
 * wildcards `* ? ~` on text equality. It has no reach into references or
 * functions: `"=SUM(A1)"` means "equals the text SUM(A1)" (H-28).
 */
import type { TraceCriteria } from "../types";
import {
  BLANK,
  boolText,
  compare,
  compareNumbers,
  ErrorValue,
  identity,
  kindRank,
  parseNumber,
  toJson,
  toText,
  type Scalar,
} from "../value/values";

/** A literal character, or one of the two wildcards. */
type Glob = { any: "one" | "many" } | { char: string };

export type WildcardTest = (text: string) => boolean;

/**
 * A test for a pattern with an unescaped `*` or `?`; null when there is none.
 *
 * Matched with two pointers, not a regular expression: `*a*a*a*b` over a long
 * text backtracks for ever as a regex. The time budget is still checked, since
 * a long pattern over long text is a lot of work even in a single pass.
 */
export function wildcard(pattern: string, checkTime: () => void = () => {}): WildcardTest | null {
  if (!/(?<!~)[*?]/.test(pattern)) return null;
  const chars = [...pattern];
  const glob: Glob[] = [];
  for (let i = 0; i < chars.length; i++) {
    const c = chars[i];
    if (c === "~" && ["*", "?", "~"].includes(chars[i + 1])) glob.push({ char: chars[++i] });
    else if (c === "*") glob.push({ any: "many" });
    else if (c === "?") glob.push({ any: "one" });
    else glob.push({ char: c });
  }
  return (text) => {
    const points = [...text];
    // The reference anchors with PCRE's `$`, which also matches before a final newline.
    return (
      matches(glob, points, checkTime) ||
      (points[points.length - 1] === "\n" && matches(glob, points.slice(0, -1), checkTime))
    );
  };
}

function matches(glob: readonly Glob[], text: readonly string[], checkTime: () => void): boolean {
  let g = 0;
  let t = 0;
  // Where to resume after the last `*`: it swallows one character more each time.
  let star = -1;
  let resume = 0;
  let work = 0;
  while (t < text.length) {
    if ((++work & 0xffff) === 0) checkTime();
    const p = glob[g];
    if (p !== undefined && "any" in p && p.any === "many") {
      star = g++;
      resume = t;
    } else if (p !== undefined && ("any" in p || sameLetter(p.char, text[t]))) {
      g++;
      t++;
    } else if (star >= 0) {
      g = star + 1;
      t = ++resume;
    } else return false;
  }
  return glob.slice(g).every((p) => "any" in p && p.any === "many");
}

const folders = new Map<string, RegExp>();

/** Two code points equal under Unicode simple case folding. */
export function sameLetter(a: string, b: string): boolean {
  if (a === b || a.toLowerCase() === b.toLowerCase()) return true;
  if (a < "\x80" && b < "\x80") return false;
  // The long s and the Kelvin sign fold without sharing a lower case.
  let folder = folders.get(a);
  if (folder === undefined) {
    if (folders.size > 1000) folders.clear();
    folder = new RegExp(`^${a.replace(/[\\^$.*+?()[\]{}|/]/, "\\$&")}$`, "iu");
    folders.set(a, folder);
  }
  return folder.test(b);
}

const OPS = [">=", "<=", "<>", "=", ">", "<"] as const;
type Op = (typeof OPS)[number];

export class Criteria {
  private constructor(
    private readonly source: string,
    private readonly op: Op,
    private readonly operand: Exclude<Scalar, ErrorValue>,
    private readonly pattern: WildcardTest | null = null,
  ) {}

  /** From a criteria argument's scalar value. */
  static from(value: Scalar, checkTime?: () => void): Criteria | ErrorValue {
    if (value instanceof ErrorValue) return value;
    if (typeof value !== "string") return new Criteria(toText(value) as string, "=", value);

    const op = OPS.find((candidate) => value.startsWith(candidate));
    const rest = op === undefined ? value : value.slice(op.length);
    const make = (operand: Exclude<Scalar, ErrorValue>, pattern: WildcardTest | null = null): Criteria =>
      new Criteria(value, op ?? "=", operand, pattern);
    if (rest === "") return make(BLANK);
    const typed = parseNumber(rest) ?? boolText(rest);
    if (typed !== null) return make(typed);
    const equality = op === undefined || op === "=" || op === "<>";
    return make(rest, equality ? wildcard(rest, checkTime) : null);
  }

  matches(cell: Scalar): boolean {
    if (this.op === "=") return this.equals(cell);
    if (this.op === "<>") return !this.equals(cell);
    if (cell === BLANK || cell instanceof ErrorValue || this.operand === BLANK) return false;
    if (kindRank(cell) !== kindRank(this.operand)) return false;
    const c = compare(cell, this.operand);
    switch (this.op) {
      case "<":
        return c < 0;
      case ">":
        return c > 0;
      case "<=":
        return c <= 0;
      case ">=":
        return c >= 0;
    }
  }

  private equals(cell: Scalar): boolean {
    if (this.operand === BLANK) return cell === BLANK || cell === "";
    if (this.pattern !== null) return typeof cell === "string" && this.pattern(cell);
    // A numeric criterion also matches numeric TEXT (captured, E-0157).
    if (typeof this.operand === "number" && typeof cell === "string") {
      const n = parseNumber(cell);
      return n !== null && compareNumbers(n, this.operand) === 0;
    }
    return typeof cell === typeof this.operand && identity(cell) === identity(this.operand);
  }

  trace(matchedRows: number[]): TraceCriteria {
    return {
      criteria: this.source,
      parsed: {
        op: this.op,
        value: toJson(this.operand),
        ...(typeof this.operand === "string" ? { wildcard: this.pattern !== null } : {}),
      },
      matchedRows,
    };
  }
}
