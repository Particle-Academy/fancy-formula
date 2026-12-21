/**
 * fancy-conformance's Google Sheets goldens (`formula/*`) run against this leg,
 * by the same rules as php/tests/Support/Goldens.php.
 *
 * A row is SKIPPED only when it needs something outside slice 1, decided
 * STATICALLY from the formula text and never from what the engine returned: a
 * skip read off the engine's own output would hide exactly the bugs the goldens
 * exist to find.
 */
import { deepEquals, loadSuite, type ConformanceCase } from "@particle-academy/fancy-conformance";
import {
  Engine,
  Formula,
  FormulaError,
  type FormulaRequest,
  type ScalarCell,
  type ScalarInput,
} from "../../src/index";

export const SUITES = [
  "formula/coerce",
  "formula/dates",
  "formula/float",
  "formula/eval-date",
  "formula/eval-info",
  "formula/eval-logical",
  "formula/eval-lookup",
  "formula/eval-math",
  "formula/eval-operators",
  "formula/eval-stat",
  "formula/eval-text",
  "formula/pricing",
  "formula/security",
];

/**
 * Rows whose GOLDEN is lossier than its declared tolerance: the export did not
 * keep what the manifest says it kept. Each is still RUN and still ASSERTED, at
 * the precision the export really holds; none is skipped.
 *
 * - `sig10`: the golden holds 10 significant digits under a 5e-15 tolerance.
 * - `tiny`: the golden is exactly 0 where the export flushed a tiny value.
 */
export const EXPORT_PRECISION: Record<string, "sig10" | "tiny"> = {
  "E-0122": "sig10",
  "P-0007": "sig10",
  "F-0002": "tiny",
  "F-0023": "tiny",
};

const KNOWN = new Set(Engine.functions().map(({ name }) => name));

export const captureId = (row: ConformanceCase): string => row.tags![0];
export const rowsOf = (suite: string): ConformanceCase[] => loadSuite(suite).cases;
export const requestOf = (row: ConformanceCase): FormulaRequest => row.input as unknown as FormulaRequest;

/** Why a row is outside slice 1, or null when slice 1 must pass it. */
export function skipReason(row: ConformanceCase): string | null {
  const request = requestOf(row);
  const source = request.formulas.result;
  let functions: string[];
  try {
    functions = Formula.parse(source).references().functions;
  } catch (e) {
    if (!(e instanceof FormulaError)) throw e;
    return null; // a parse error is in scope: it must come out as FORMULA_SYNTAX
  }
  const later = functions.filter((name) => !KNOWN.has(name));
  if (later.length > 0) return `slice 2: ${later.join(", ")} not in slice 1`;
  return /TEXT\(/i.test(source) && hasDateCode(request) ? "slice 2: TEXT date and time format codes" : null;
}

/** Does any TEXT format in the row, literal or read from an input, carry a date or time code? */
function hasDateCode({ formulas, inputs = {} }: FormulaRequest): boolean {
  const literals = [...formulas.result.matchAll(/"((?:[^"]|"")*)"/g)].map((m) => m[1]);
  const values = Object.values(inputs).map((input) => (input as ScalarInput).value);
  return [...literals, ...values.filter((v) => typeof v === "string")].some(
    (s) => /[yYdDhHsS]|(?<![0#])[mM]/.test(s.replace(/"[^"]*"/g, "")) && /[a-zA-Z]/.test(s),
  );
}

/**
 * What the engine says for one row, in the row's own vocabulary: `{value}`. The
 * two places our contract REFUSES what Sheets shows as a value (SPEC.md section
 * 2) map to that value, and only when that is the ONLY diagnostic code.
 */
function run(row: ConformanceCase): { value: ScalarCell } | { refused: unknown } {
  const out = new Engine().evaluate(requestOf(row));
  if (!out.ok) {
    const codes = out.code === "FORMULA_CHECK_FAILED" ? [...new Set(out.diagnostics.map((d) => d.code))] : [];
    if (codes.join() === "FORMULA_SYNTAX") return { value: { t: "error", v: "#ERROR!" } };
    if (codes.join() === "FORMULA_ARITY") return { value: { t: "error", v: "#N/A" } };
    return { refused: out };
  }
  // Format tags and error details are not what a golden decides.
  const { format: _, detail: __, ...value } = out.results.result.value as Record<string, unknown>;
  return { value: value as unknown as ScalarCell };
}

export interface SuiteResult {
  passed: number;
  failed: { id: string; title: string; expected: unknown; actual: unknown }[];
  skipped: { id: string; reason: string }[];
}

export function runSuite(suite: string): SuiteResult {
  const result: SuiteResult = { passed: 0, failed: [], skipped: [] };
  for (const row of rowsOf(suite)) {
    const id = captureId(row);
    const reason = skipReason(row);
    if (reason !== null) {
      result.skipped.push({ id, reason });
      continue;
    }
    const actual = run(row);
    const mode = Object.hasOwn(EXPORT_PRECISION, id) ? EXPORT_PRECISION[id] : null;
    const pass =
      mode === null
        ? deepEquals(actual, row.expected, row.tolerance)
        : equalAsExported(mode, actual, row.expected as { value: ScalarCell });
    if (pass) result.passed++;
    else result.failed.push({ id, title: row.title, expected: row.expected, actual });
  }
  return result;
}

function equalAsExported(mode: "sig10" | "tiny", actual: object, { value }: { value: ScalarCell }): boolean {
  const ours = (actual as { value?: ScalarCell }).value;
  if (ours?.t !== "number" || value.t !== "number") return false;
  if (mode === "tiny") return value.v === 0 && Math.abs(ours.v) < 1e-15;
  return ours.v.toExponential(9) === value.v.toExponential(9);
}
