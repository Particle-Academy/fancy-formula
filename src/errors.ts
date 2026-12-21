import { byteLength, fromByteString, toByteString } from "./bytes";

/** Parse failures: thrown by `Formula.parse()`, reported by `check()`. */
export const PARSE_CODES = ["FORMULA_SYNTAX", "FORMULA_TOO_LONG", "FORMULA_TOO_DEEP"] as const;

/** `check()` diagnostics with severity `error`. */
export const CHECK_ERROR_CODES = [
  "FORMULA_UNKNOWN_FUNCTION",
  "FORMULA_UNKNOWN_NAME",
  "FORMULA_CIRCULAR",
  "FORMULA_ARITY",
  "FORMULA_TYPE",
  "FORMULA_REFUSED_FUNCTION",
  "FORMULA_NEEDS_CLOCK",
  "FORMULA_NEEDS_SEED",
  "FORMULA_INPUT_INVALID",
  "FORMULA_DYNAMIC_REFERENCE",
] as const;

/** Diagnostics with severity `warning`. They never stop a run. */
export const WARNING_CODES = [
  "FORMULA_TYPE_COERCES",
  "FORMULA_PERCENT_SUSPICIOUS",
  "FORMULA_CURRENCY_MIXED",
  "FORMULA_LOOKUP_UNSORTED",
] as const;

/** `evaluate()` aborts: the whole run fails, nothing is reported as success. */
export const LIMIT_CODES = [
  "FORMULA_LIMIT_RANGE",
  "FORMULA_LIMIT_ARRAY",
  "FORMULA_LIMIT_LAMBDA_DEPTH",
  "FORMULA_LIMIT_STEPS",
  "FORMULA_LIMIT_TEXT",
  "FORMULA_LIMIT_CELLS",
  "FORMULA_LIMIT_TIME",
] as const;

/** `evaluate()` refusals that happen before any formula runs. */
export const REFUSAL_CODES = ["FORMULA_INPUT_CONSTRAINT", "FORMULA_CHECK_FAILED"] as const;

export type ParseCode = (typeof PARSE_CODES)[number];
export type CheckErrorCode = (typeof CHECK_ERROR_CODES)[number];
export type WarningCode = (typeof WARNING_CODES)[number];
export type LimitCode = (typeof LIMIT_CODES)[number];
export type RefusalCode = (typeof REFUSAL_CODES)[number];

/** Longest formula quoted back in a message, in UTF-8 bytes; longer ones are elided. */
const QUOTE_LIMIT = 120;

/**
 * Thrown for a formula that cannot be lexed or parsed. NEVER returned, and
 * never turned into a `#ERROR!` value.
 *
 * `errorCode` is the contract; the message is for people and may change. `at`
 * is a UTF-8 BYTE offset into the formula, as in every other leg, not a
 * JavaScript string index: they differ as soon as the formula holds anything
 * outside ASCII.
 */
export class FormulaError extends Error {
  override readonly name = "FormulaError";

  constructor(
    /** The message without the position and the quoted formula. */
    readonly reason: string,
    readonly formula: string,
    readonly at: number,
    readonly errorCode: ParseCode = "FORMULA_SYNTAX",
  ) {
    super(`${reason} (at offset ${at} in \`${quote(formula)}\`)`);
  }
}

function quote(formula: string): string {
  if (byteLength(formula) <= QUOTE_LIMIT) return formula;
  const bytes = toByteString(formula);
  // Back off to a character boundary: a continuation byte is 10xxxxxx.
  let cut = QUOTE_LIMIT;
  while (cut > 0 && (bytes.charCodeAt(cut) & 0xc0) === 0x80) cut--;
  return `${fromByteString(bytes.slice(0, cut))}...`;
}
