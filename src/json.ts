/**
 * JSON as the PHP leg writes it. Digests and the fingerprint are SHA-256 over
 * JSON text, and some diagnostics quote a value as JSON, so the text itself has
 * to match, not just the value. Three things differ from `JSON.stringify`:
 * exponents (`1.0e+17` for `100000000000000000`), the two Unicode line
 * separators (always escaped), and an empty object, which a PHP array cannot
 * tell from a list.
 */
import { compareBytes } from "./bytes";
import { scientific } from "./decimal";

/** A finite double the way PHP prints the shortest form that round-trips. */
export function jsonNumberText(v: number): string {
  if (v === 0) return Object.is(v, -0) ? "-0" : "0";
  const shortest = v.toExponential();
  const e = shortest.indexOf("e");
  const exponent = Number(shortest.slice(e + 1));
  if (exponent >= -4 && exponent < 17) return String(v);
  const mantissa = shortest.slice(0, e);
  return `${mantissa}${mantissa.includes(".") ? "" : ".0"}e${exponent < 0 ? "-" : "+"}${Math.abs(exponent)}`;
}

/** A number as PHP interpolates it into a string: 14 significant digits. */
export function echoNumber(v: number): string {
  if (Number.isSafeInteger(v)) return String(v === 0 ? 0 : v);
  const [digits, exponent] = scientific(Math.abs(v), 14);
  const sign = v < 0 ? "-" : "";
  const significant = digits.replace(/0+$/, "");
  if (exponent < -4 || exponent >= 14) {
    const fraction = significant.length > 1 ? significant.slice(1) : "0";
    return `${sign}${significant[0]}.${fraction}E${exponent < 0 ? "-" : "+"}${Math.abs(exponent)}`;
  }
  if (exponent < 0) return `${sign}0.${"0".repeat(-exponent - 1)}${significant}`;
  const whole = significant.padEnd(exponent + 1, "0").slice(0, exponent + 1);
  const rest = significant.slice(exponent + 1);
  return sign + whole + (rest === "" ? "" : `.${rest}`);
}

const BACKSLASH = String.fromCharCode(0x5c);

/** U+2028 and U+2029, built from code points: written literally they would end the line. */
const LINE_SEPARATORS = new RegExp(`[${String.fromCharCode(0x2028, 0x2029)}]`, "g");

const hex4 = (c: string): string => `${BACKSLASH}u${c.charCodeAt(0).toString(16).padStart(4, "0")}`;

/** Text with slashes and Unicode left alone. */
export function jsonText(v: string): string {
  return JSON.stringify(v).replace(LINE_SEPARATORS, hex4);
}

/** Text with PHP's DEFAULT flags: slashes and every non-ASCII character escaped. */
function jsonTextEscaped(v: string): string {
  return JSON.stringify(v).replaceAll("/", `${BACKSLASH}/`).replace(/[^\0-\x7f]/g, hex4);
}

export type Dict = Record<string, unknown>;

/** An object or a list: what a JSON container decodes to. */
export function isContainer(v: unknown): v is Dict {
  return typeof v === "object" && v !== null;
}

/** An OWN member, or undefined: `toString` is not a member of `{}`. */
export function member(v: unknown, key: string): unknown {
  return isContainer(v) && Object.hasOwn(v, key) ? v[key] : undefined;
}

/** Set an own member whatever its name: a plain assignment to `__proto__` sets the prototype. */
export function setMember<T>(target: Record<string, T>, key: string, value: T): void {
  if (key === "__proto__") {
    Object.defineProperty(target, key, { value, enumerable: true, configurable: true, writable: true });
  } else {
    target[key] = value;
  }
}

/** A plain object from pairs, whatever the names. */
export function toRecord<T>(pairs: Iterable<readonly [string, T]>): Record<string, T> {
  const out: Record<string, T> = {};
  for (const [key, value] of pairs) setMember(out, key, value);
  return out;
}

/** Own members that carry a value: `{a: undefined}` has none, as after JSON. */
export function entries(v: unknown): [string, unknown][] {
  return isContainer(v) ? Object.entries(v).filter(([, item]) => item !== undefined) : [];
}

/** The member values of an object or list, in order. */
export function valuesOf(v: unknown): unknown[] {
  return Array.isArray(v) ? v : entries(v).map(([, item]) => item);
}

/**
 * The items of a list, or null. An object whose keys are 0..n-1 counts, an
 * empty object included: decoded in PHP the two are the same array.
 */
export function listOf(v: unknown): unknown[] | null {
  if (Array.isArray(v)) return v;
  if (!isContainer(v)) return null;
  const members = entries(v);
  return members.every(([k], i) => k === String(i)) ? members.map(([, item]) => item) : null;
}

function encode(v: unknown, text: (s: string) => string, sort: boolean): string {
  switch (typeof v) {
    case "string":
      return text(v);
    case "number":
      return Number.isFinite(v) ? jsonNumberText(v === 0 ? 0 : v) : "null";
    case "boolean":
      return v ? "true" : "false";
    case "object": {
      if (v === null) return "null";
      const members = v instanceof Map ? ([...v] as [string, unknown][]) : null;
      const list = members === null ? listOf(v) : members.length === 0 ? [] : null;
      if (list !== null) return `[${list.map((item) => encode(item ?? null, text, sort)).join(",")}]`;
      const pairs = members ?? entries(v);
      if (sort) pairs.sort(([a], [b]) => compareBytes(a, b));
      return `{${pairs.map(([k, item]) => `${text(k)}:${encode(item, text, sort)}`).join(",")}}`;
    }
    default:
      return "null";
  }
}

/** JSON of a value quoted inside a message, with PHP's default escaping. */
export function quotedJson(v: unknown): string {
  return encode(v, jsonTextEscaped, false);
}

/** JSON with slashes and Unicode unescaped, members in their own order. */
export function plainJson(v: unknown): string {
  return encode(v, jsonText, false);
}

/** Canonical JSON: members sorted by UTF-8 bytes, recursively. What the fingerprint hashes. */
export function canonicalJson(v: unknown): string {
  return encode(v, jsonText, true);
}
