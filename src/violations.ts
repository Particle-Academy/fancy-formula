/**
 * Orders and caps input-constraint violations into a FORMULA_INPUT_CONSTRAINT
 * refusal (SPEC.md section 8.2.3). The engine finds violations in whatever
 * order its loops run; this turns them into the ONE order every leg reports, so
 * the same bad input always shows the same first violations. Every comparison
 * is on a value, never on discovery or member order.
 */
import { compareBytes } from "./bytes";
import { canonicalJson, entries, isContainer, listOf, member, quotedJson, toRecord } from "./json";
import type { ConstraintRefusal, Violation } from "./types";

export const PER_INPUT_CAP = 100;
export const REQUEST_CAP = 500;

/** Rule rank: the tiebreak after input, row and column. Input-level rules first. */
export const RULE_ORDER = [
  "type",
  "required",
  "requiredWhen",
  "integer",
  "min",
  "max",
  "oneOf",
  "indexInto",
  "oneOfRange",
  "columns",
  "key.sorted",
  "key.unique",
  "column.required",
  "column.integer",
  "column.min",
  "column.max",
  "column.oneOf",
  "column.oneOfColumn",
] as const;

export type Rule = (typeof RULE_ORDER)[number];

const RANK: ReadonlyMap<unknown, number> = new Map(RULE_ORDER.map((rule, i) => [rule, i]));

const position = (v: unknown): number => (typeof v === "number" && Number.isInteger(v) ? v : 0);

/** The refusal for every violation found, in any order. Throws a RangeError for an empty or malformed list. */
export function violationRefusal(violations: readonly Violation[], message?: string): ConstraintRefusal {
  if (violations.length === 0) throw new RangeError("A constraint refusal needs at least one violation.");
  const keyed = violations.map((v) => {
    const input = member(v, "input");
    if (typeof input !== "string" || input === "") throw new RangeError("A violation needs an input binding.");
    const rank = RANK.get(member(v, "rule"));
    if (rank === undefined) {
      throw new RangeError(`Unknown violation rule ${quotedJson(member(v, "rule") ?? null)}.`);
    }
    const header = member(v, "header");
    return {
      input,
      row: position(member(v, "row")),
      column: position(member(v, "column")),
      rank,
      header: typeof header === "string" ? header : "",
      json: canonicalJson(v),
      violation: canonicalMembers(v) as Violation,
    };
  });
  keyed.sort(
    (a, b) =>
      compareBytes(a.input, b.input) ||
      a.row - b.row ||
      a.column - b.column ||
      a.rank - b.rank ||
      compareBytes(a.header, b.header) ||
      compareBytes(a.json, b.json),
  );

  const reported: Violation[] = [];
  const seen = new Map<string, number>();
  const truncated = new Map<string, number>();
  let byRequest = 0;
  for (const { input, violation } of keyed) {
    const n = (seen.get(input) ?? 0) + 1;
    seen.set(input, n);
    if (n <= PER_INPUT_CAP && reported.length < REQUEST_CAP) {
      reported.push(violation);
      continue;
    }
    truncated.set(input, (truncated.get(input) ?? 0) + 1);
    if (n <= PER_INPUT_CAP) byRequest++;
  }

  const plural = (n: number): string => (n === 1 ? "" : "s");
  return {
    ok: false,
    code: "FORMULA_INPUT_CONSTRAINT",
    message:
      message ??
      `${keyed.length} input constraint violation${plural(keyed.length)} across ` +
        `${seen.size} input${plural(seen.size)}; no formula ran.`,
    violations: reported,
    ...(truncated.size > 0 ? { truncatedViolations: toRecord(truncated) } : {}),
    ...(byRequest > 0 ? { truncatedByRequestCap: byRequest } : {}),
  };
}

/** Members sorted by name, recursively; lists keep their order. */
function canonicalMembers(v: unknown): unknown {
  if (!isContainer(v)) return v;
  const list = listOf(v);
  if (list !== null) return list.map(canonicalMembers);
  return toRecord(
    entries(v)
      .sort(([a], [b]) => compareBytes(a, b))
      .map(([k, item]) => [k, canonicalMembers(item)] as const),
  );
}
