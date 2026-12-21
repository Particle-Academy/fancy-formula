/**
 * The engine (SPEC.md section 1). Policy is constructor state built by the
 * host; a request may only tighten limits.
 *
 * ```ts
 * const engine = new Engine({ limits: Limits.defaults().with({ wallClockMs: 500 }) });
 * engine.check(request);    // declarations only: a check report
 * engine.evaluate(request); // check(), constraints, then the run
 * ```
 *
 * Three outcomes never collapse: a malformed formula is a check diagnostic and
 * `evaluate()` refuses (FORMULA_CHECK_FAILED); a spreadsheet error is a VALUE;
 * a broken limit aborts the whole run with no partial results.
 */
import { analyse, evaluationOrder, hasErrors } from "./analysis";
import { compareBytes } from "./bytes";
import { iso, isoDateTime, parseIso } from "./dates";
import { general } from "./decimal";
import { Budget, LimitExceeded } from "./eval/budget";
import { findViolations } from "./eval/constraints";
import { Evaluator } from "./eval/evaluator";
import { formatFor } from "./eval/input";
import { Recorder } from "./eval/recorder";
import type { Workbook } from "./eval/workbook";
import type { Formula } from "./formula";
import { inventory, type FunctionInfo } from "./functions";
import { canonicalJson, member, toRecord } from "./json";
import { resolveOptions, type Clock, type EngineOptions, type ResolvedOptions } from "./policy";
import { sha256 } from "./sha256";
import { quoteSheet } from "./syntax/printer";
import type {
  Cell,
  CheckReport,
  Diagnostic,
  Evaluation,
  EvaluationSuccess,
  FormulaRequest,
  NumberFormat,
  Trace,
  TraceExternal,
  TraceLevel,
} from "./types";
import { columnName, Matrix } from "./value/matrix";
import { BLANK, ErrorValue, scalarCell, toCell, type Scalar, type Value } from "./value/values";
import { violationRefusal } from "./violations";

export class Engine {
  /**
   * The engine contract this leg implements, NOT the npm version. It is hashed
   * into every fingerprint, so it is the same text in every leg: that is what
   * makes a fingerprint from PHP equal one from Node.
   */
  static readonly ENGINE = "fancy-formula 0.1.0";
  static readonly SPEC = "1";

  readonly #options: ResolvedOptions;

  constructor(options: EngineOptions = {}) {
    this.#options = resolveOptions(options);
  }

  /** The function inventory: what this engine evaluates. */
  static functions(): FunctionInfo[] {
    return inventory();
  }

  /**
   * Static analysis with no data needed (the save-time call). Values, when
   * present, are checked for fitting their declared types.
   */
  check(request: FormulaRequest): CheckReport {
    const { diagnostics, workbook } = analyse(request, this.#options);
    const references = [...workbook.formulas].map(([b, f]) => [b, f.references()] as const);
    return {
      ok: !hasErrors(diagnostics),
      engine: Engine.ENGINE,
      spec: Engine.SPEC,
      diagnostics,
      ...(references.length > 0 ? { references: toRecord(references) } : {}),
    };
  }

  /** `check()`, then the input constraints, then the run. */
  evaluate(request: FormulaRequest): Evaluation {
    const { diagnostics, limits, workbook, dependencies, outputs } = analyse(request, this.#options);
    if (hasErrors(diagnostics)) {
      const errors = diagnostics.filter((d) => d.severity === "error").length;
      return {
        ok: false,
        code: "FORMULA_CHECK_FAILED",
        message: `check() reported ${errors} error${errors === 1 ? "" : "s"}; nothing was evaluated.`,
        diagnostics,
      };
    }
    const cells = workbook.totalInputCells();
    const limit = limits.get("maxInputCells");
    if (cells > limit) {
      const message = `The inputs hold ${cells} cells; the limit is ${limit}.`;
      return { ok: false, code: "FORMULA_LIMIT_CELLS", message, limit };
    }
    // Constraints BEFORE any formula runs: a bad input is the host's data
    // error, never a spreadsheet value.
    const violations = findViolations(workbook.inputs);
    if (violations.length > 0) return violationRefusal(violations);

    const requested = member(request, "trace");
    const level = (typeof requested === "string" ? requested : "lookups") as TraceLevel;
    // The clock is read ONCE: every NOW() in a run sees the same instant.
    const clock = this.#options.clock === null ? null : readClock(this.#options.clock);
    const evaluator = new Evaluator(workbook, new Budget(limits), {
      clockSerial: clock?.serial ?? null,
      clockText: clock?.text ?? null,
      providers: this.#options.providers,
    });
    const recorders = new Map<string, Recorder>();
    let current: string | undefined;
    try {
      for (current of evaluationOrder(outputs.keys(), dependencies)) {
        const recorder = new Recorder(level, limits.get("maxTraceSteps"));
        recorders.set(current, recorder);
        workbook.results.set(current, evaluator.run(current, workbook.formulas.get(current)!, recorder));
      }
    } catch (e) {
      if (!(e instanceof LimitExceeded)) throw e;
      return { ok: false, code: e.code, message: e.message, limit: e.limit, at: current };
    }

    const results: [string, { value: Cell; display?: string }][] = [];
    const traces: [string, Trace][] = [];
    for (const [binding, declared] of outputs) {
      const formula = workbook.formulas.get(binding)!;
      const value = outputValue(workbook.results.get(binding) ?? BLANK);
      const format = typeof value === "number" ? outputFormat(declared, workbook, formula) : null;
      const cell = { ...scalarCell(value), ...(format === null ? {} : { format }) } as Cell;
      results.push([
        binding,
        typeof value === "number" ? { value: cell, display: display(value, format) } : { value: cell },
      ]);
      if (level !== "none") traces.push([binding, recorders.get(binding)!.trace(formula.normalized(), cell)]);
    }

    const unsorted = [...evaluator.unsorted].sort(compareBytes).map(
      (target): Diagnostic => ({
        code: "FORMULA_LOOKUP_UNSORTED",
        severity: "warning",
        target,
        message:
          "Approximate match over an unsorted column; the result follows Sheets' search and may surprise a reader.",
      }),
    );
    return {
      ok: true,
      engine: Engine.ENGINE,
      spec: Engine.SPEC,
      fingerprint: this.#fingerprint(workbook, outputs, clock?.text ?? null, evaluator.externals),
      results: toRecord(results),
      traces: toRecord(traces),
      warnings: [...diagnostics, ...unsorted],
    } satisfies EvaluationSuccess;
  }

  /**
   * SHA-256 over the canonical JSON of the normalised formulas, the converted
   * inputs, names, outputs, clock, seed, providers, engine and spec.
   */
  #fingerprint(
    workbook: Workbook,
    outputs: ReadonlyMap<string, unknown>,
    clock: string | null,
    providers: TraceExternal[],
  ): string {
    const inputs = [...workbook.inputs].map(([binding, input]) => {
      const entry: Record<string, unknown> = { type: input.type };
      if (input.currency !== null) entry.currency = input.currency;
      if (input.matrix !== null) {
        entry.rows = input.matrix.rows.map((row) => row.map(scalarCell));
        entry.header = input.header;
      } else if (input.present) entry.value = toCell(input.value);
      return [binding, entry] as const;
    });
    const names = [...workbook.names].map(([name, a]) => {
      const corners = `${columnName(a.c1)}${a.r1}:${columnName(a.c2)}${a.r2}`;
      return [name, `${quoteSheet(a.sheet)}!${corners}`] as const;
    });
    const seed = this.#options.random;
    const document = {
      clock,
      engine: Engine.ENGINE,
      formulas: new Map([...workbook.formulas].map(([b, f]) => [b, f.normalized()])),
      inputs: new Map(inputs),
      names: new Map(names),
      outputs,
      providers,
      seed: seed === null ? null : `sha256:${seed.digest}`,
      spec: Engine.SPEC,
    };
    return `sha256:${sha256(canonicalJson(document))}`;
  }
}

function readClock(clock: Clock): { serial: number; text: string } {
  const local = clock.localDateTime();
  const serial = parseIso(local, true);
  if (serial === null) throw new RangeError("The clock must give a real local date-time, YYYY-MM-DDTHH:MM:SS.");
  return { serial, text: `${local} ${clock.zone()}` };
}

/** A scalar output never spills (SPEC.md 9.3): a 1x1 array is its element, anything bigger is a #REF!. */
function outputValue(v: Value): Scalar {
  if (!(v instanceof Matrix)) return v;
  return v.size === 1
    ? v.first()
    : ErrorValue.ref(`A ${v.height}x${v.width} array reached a scalar output.`);
}

const DATE_FUNCTIONS = ["DATE", "EDATE", "EOMONTH", "TODAY"];

/**
 * The format tag of a number result: the output's declared type, or what the
 * formula reads straight from (a typed input, DATE, TODAY, NOW).
 */
function outputFormat(declared: unknown, workbook: Workbook, formula: Formula): NumberFormat | null {
  const type = member(declared, "type");
  if (typeof type === "string") {
    const currency = member(declared, "currency");
    return formatFor(type, typeof currency === "string" ? currency : null);
  }
  let node = formula.ast();
  while (node.type === "paren") node = node.expr;
  if (node.type === "name") {
    const resolved = workbook.resolve(node.name);
    return resolved?.kind === "input" ? workbook.inputs.get(resolved.binding)!.format : null;
  }
  if (node.type !== "call") return null;
  if (node.name === "NOW") return { kind: "datetime" };
  return DATE_FUNCTIONS.includes(node.name) ? { kind: "date" } : null;
}

function display(value: number, format: NumberFormat | null): string {
  const date = format?.kind === "date" ? iso(value) : format?.kind === "datetime" ? isoDateTime(value) : null;
  // A number past the calendar shows as the number it is.
  return date ?? general(value);
}
