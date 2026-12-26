/**
 * The tree-walking evaluator. Pure: it reads the Workbook, spends the Budget,
 * and records into the current formula's Recorder.
 *
 * Scalar context vs array context: outside SUMPRODUCT's arguments an operator
 * given a multi-cell array takes its first element (HYPOTHESIS H-11). Inside
 * them operators work element by element, which is what
 * `SUMPRODUCT({TRUE,a,b}*1, {...})` needs.
 */
import { asciiUpper } from "../bytes";
import { finite, roundTo } from "../decimal";
import type { Formula } from "../formula";
import { LAZY, REGISTRY, TRACED } from "../functions";
import { member } from "../json";
import type { ExternalProvider } from "../policy";
import type { AstNode, CallNode, RefNode } from "../syntax/ast";
import { canonicalRef, print, type Span } from "../syntax/printer";
import type { ScalarCell, TraceExternal, TraceStep } from "../types";
import { Matrix } from "../value/matrix";
import {
  BLANK,
  compare,
  ErrorValue,
  scalarCell,
  toCell,
  toNumber,
  toText,
  type Scalar,
  type Value,
} from "../value/values";
import { asMatrix, scalarOf, type Arg } from "./args";
import type { Budget } from "./budget";
import { fromExchange } from "./input";
import { EAGER, LAZY_CALLS } from "./library";
import { arithmetic } from "./library/math";
import type { Recorder } from "./recorder";
import { blockOf, type Block, type Workbook } from "./workbook";

/** LET names (upper-cased) => value. */
export type Env = ReadonlyMap<string, Value>;

/** What a lookup or criteria function leaves for its trace step. */
export type StepDetail = Pick<TraceStep, "mode" | "lookup" | "criteria">;

const COMPARISONS: Record<string, (order: number) => boolean> = {
  "=": (c) => c === 0,
  "<>": (c) => c !== 0,
  "<": (c) => c < 0,
  ">": (c) => c > 0,
  "<=": (c) => c <= 0,
  ">=": (c) => c >= 0,
};

export interface EvaluatorOptions {
  /** The host clock as a serial, read once for the run. */
  clockSerial: number | null;
  clockText: string | null;
  providers: ReadonlyMap<string, ExternalProvider>;
}

export class Evaluator {
  /** Bindings whose approximate lookups ran over unsorted keys. */
  readonly unsorted = new Set<string>();
  /** Every provider call of the run, in order (for the fingerprint). */
  readonly externals: TraceExternal[] = [];

  private rec!: Recorder;
  private sheet: string | null = null;
  private spans: ReadonlyMap<number, Span> = new Map();
  private binding = "";
  private stepDetail: StepDetail | null = null;

  constructor(
    private readonly workbook: Workbook,
    readonly budget: Budget,
    private readonly options: EvaluatorOptions,
  ) {}

  /** Evaluate one formula, its dependencies already in the workbook. */
  run(binding: string, formula: Formula, rec: Recorder): Value {
    this.rec = rec;
    this.binding = binding;
    this.sheet = this.workbook.formulaAt.get(binding)?.sheet ?? null;
    this.spans = formula.spans();
    return this.evaluate(formula.ast(), new Map(), false);
  }

  evaluate(n: AstNode, env: Env, array: boolean): Value {
    this.budget.step();
    switch (n.type) {
      case "number":
        return finite(n.value) ?? ErrorValue.num("The number is too large.");
      case "string":
      case "bool":
        return n.value;
      case "error":
        return new ErrorValue(n.value as ErrorValue["code"]);
      case "empty":
        return BLANK;
      case "paren":
        return this.evaluate(n.expr, env, array);
      case "name":
        return this.name(n.name, env);
      case "ref":
        return this.reference(n);
      case "array":
        this.budget.arrayCells(n.rows.length * n.rows[0].length);
        // HYPOTHESIS H-21: a reference inside an array literal is its value.
        return new Matrix(
          n.rows.map((row) => row.map((cell) => this.scalar(this.evaluate(cell, env, false)))),
        );
      case "unary":
        // Unary plus passes its operand through, text included.
        return this.map1(this.evaluate(n.operand, env, array), array, (v) => {
          if (n.op === "+") return v;
          const x = toNumber(v);
          return x instanceof ErrorValue ? x : x === 0 ? 0 : -x;
        });
      case "percent":
        return this.map1(this.evaluate(n.operand, env, array), array, (v) => {
          const x = toNumber(v);
          return x instanceof ErrorValue ? x : x / 100;
        });
      case "binary": {
        const left = this.evaluate(n.left, env, array);
        const right = this.evaluate(n.right, env, array);
        return this.map2(left, right, array, (a, b) => this.binary(n.op, a, b));
      }
      case "let": {
        const inner = new Map(env);
        for (const b of n.bindings) inner.set(asciiUpper(b.name), this.evaluate(b.value, inner, false));
        return this.evaluate(n.body, inner, array);
      }
      case "call":
        return this.call(n, env);
      case "lambda":
      case "invoke":
        // Refused by check() until P2.
        return ErrorValue.value("LAMBDA is evaluated from P2.");
    }
  }

  // ------------------------------------------------------------------ reads

  private name(name: string, env: Env): Value {
    const local = env.get(asciiUpper(name));
    if (local !== undefined) return local;
    const resolved = this.workbook.resolve(name);
    // check() refuses unknown names; this is the belt to its braces.
    if (resolved === null) return new ErrorValue("#NAME?", `Unknown name ${name}.`);
    const { kind, binding } = resolved;
    if (kind === "input") {
      const input = this.workbook.inputs.get(binding)!;
      if (input.formulaMetadataIgnored) this.rec.ignoredMetadata(binding);
      const value = input.matrix ?? Matrix.scalar(input.value);
      this.rec.read(binding, "name", "input", value);
      return value;
    }
    if (kind === "formula") {
      this.rec.depends(binding);
      const value = asMatrix(this.workbook.results.get(binding) ?? BLANK);
      this.rec.read(binding, "name", "formula", value);
      return value;
    }
    const block = blockOf(this.workbook.names.get(binding)!);
    return this.readBlock(block, binding, "name");
  }

  private reference(n: RefNode): Matrix {
    const sheet = n.sheet ?? this.sheet;
    // check() refuses a sheetless reference in a name-bound formula.
    if (sheet === null) return Matrix.scalar(ErrorValue.ref("A cell reference needs a sheet."));
    const label = canonicalRef({ sheet, text: n.text });
    return this.readBlock(this.workbook.corners(n, sheet), label, n.kind === "cell" ? "cell" : "range");
  }

  private readBlock(block: Block, label: string, kind: "name" | "cell" | "range"): Matrix {
    const cells = (block.r2 - block.r1 + 1) * (block.c2 - block.c1 + 1);
    this.budget.rangeCells(cells, label);
    this.budget.step(cells);
    const formulas = this.workbook.formulasIn(block);
    for (const dependency of formulas) this.rec.depends(dependency);
    const matrix = this.workbook.read(block);
    const input = this.workbook.inputAt(block);
    if (input?.formulaMetadataIgnored) this.rec.ignoredMetadata(input.binding);
    this.rec.read(label, kind, formulas.length > 0 ? "formula" : "input", matrix);
    return matrix;
  }

  // -------------------------------------------------------------- operators

  /** A scalar from a value: a multi-cell array takes its first element (HYPOTHESIS H-11). */
  scalar(v: Value): Scalar {
    return v instanceof Matrix ? v.first() : v;
  }

  private map1(v: Value, array: boolean, f: (v: Scalar) => Scalar): Value {
    if (!array || !(v instanceof Matrix)) return f(this.scalar(v));
    this.budget.arrayCells(v.size);
    const rows = v.rows.map((row) => row.map(f));
    this.budget.step(v.size);
    return new Matrix(rows);
  }

  /** Element-wise with broadcasting in array context; out-of-shape cells are #N/A. */
  private map2(a: Value, b: Value, array: boolean, f: (a: Scalar, b: Scalar) => Scalar): Value {
    if (!array || !(a instanceof Matrix || b instanceof Matrix)) return f(this.scalar(a), this.scalar(b));
    const [x, y] = [asMatrix(a), asMatrix(b)];
    const height = Math.max(x.height, y.height);
    const width = Math.max(x.width, y.width);
    this.budget.arrayCells(height * width);
    this.budget.step(height * width);
    const pick = (m: Matrix, r: number, c: number): Scalar => {
      const row = m.height === 1 ? 0 : r;
      const column = m.width === 1 ? 0 : c;
      return row >= m.height || column >= m.width
        ? ErrorValue.na("The arrays are different sizes.")
        : m.at(row, column);
    };
    const rows = Array.from({ length: height }, (_, r) =>
      Array.from({ length: width }, (_, c) => {
        const p = pick(x, r, c);
        const q = pick(y, r, c);
        return p instanceof ErrorValue ? p : q instanceof ErrorValue ? q : f(p, q);
      }),
    );
    return new Matrix(rows);
  }

  /** One scalar binary operation. The left error wins (HYPOTHESIS H-20). */
  private binary(op: string, a: Scalar, b: Scalar): Scalar {
    if (a instanceof ErrorValue) return a;
    if (b instanceof ErrorValue) return b;
    if (op === "&") {
      const joined = `${toText(a) as string}${toText(b) as string}`;
      this.budget.text(joined.length);
      return joined;
    }
    if (Object.hasOwn(COMPARISONS, op)) return COMPARISONS[op](compare(a, b));
    const x = toNumber(a);
    if (x instanceof ErrorValue) return x;
    const y = toNumber(b);
    return y instanceof ErrorValue ? y : arithmetic(op, x, y);
  }

  // -------------------------------------------------------------- functions

  private call(n: CallNode, env: Env): Value {
    const { name } = n;
    if (!REGISTRY.has(name)) {
      const provider = this.options.providers.get(name);
      return provider === undefined
        ? new ErrorValue("#NAME?", `Unknown function ${name}.`)
        : this.external(provider, n, env);
    }

    const saved = this.stepDetail;
    this.stepDetail = null;
    // SUMPRODUCT's arguments are an array context.
    const result = LAZY.has(name)
      ? LAZY_CALLS[name](this, n.args, env)
      : EAGER[name](
          this,
          n.args.map((arg) => (arg.type === "empty" ? null : this.evaluate(arg, env, name === "SUMPRODUCT"))),
          n.args,
        );
    const detail = this.stepDetail as StepDetail | null;
    this.stepDetail = saved;

    if (this.rec.wants(TRACED.has(name))) {
      this.rec.step({
        fn: name,
        span: this.spans.get(n.id) ?? [0, 0],
        ...detail,
        result: toCell(result instanceof Matrix && result.size === 1 ? result.first() : result),
      });
    }
    return result;
  }

  /**
   * Call a host provider. Arguments go out and the response comes back as
   * exchange cells; the call is recorded in the trace and the fingerprint.
   */
  private external(provider: ExternalProvider, n: CallNode, env: Env): Scalar {
    const args: ScalarCell[] = [];
    for (const arg of n.args) {
      const v = scalarOf(arg.type === "empty" ? null : this.evaluate(arg, env, false));
      if (v instanceof ErrorValue) return v;
      args.push(scalarCell(v));
    }
    const started = performance.now();
    const response: unknown = provider.call(args, { function: n.name, binding: this.binding });
    const elapsedMs = Math.round((performance.now() - started) * 1000) / 1000;
    const value =
      (member(response, "t") === "array" ? null : fromExchange(response)) ??
      ErrorValue.value(`${n.name}'s provider returned something that is not a scalar exchange cell.`);
    const record = { fn: n.name, args, response: scalarCell(value) };
    this.externals.push(record);
    this.rec.external({ ...record, elapsedMs });
    this.budget.step();
    return value;
  }

  // ---------------------------------------------------------------- helpers

  /** A number argument, or the error that stops the function. */
  number(v: Arg | undefined, fallback = 0): number | ErrorValue {
    return v === null || v === undefined ? fallback : toNumber(this.scalar(v));
  }

  /** An integer argument, truncated toward zero on its 15-digit value. */
  integer(v: Arg | undefined, fallback = 0): number | ErrorValue {
    const x = this.number(v, fallback);
    if (x instanceof ErrorValue) return x;
    return Math.abs(x) > 1e15 ? ErrorValue.num("The number is out of range.") : roundTo(x, 0, "down");
  }

  /** The canonical text of an argument, for a trace's `range`. */
  label(node: AstNode): string {
    return print(node).text.slice(1);
  }

  detail(detail: StepDetail): void {
    this.stepDetail = detail;
  }

  /** The recorded rows of a criteria step were cut short. */
  truncate(): void {
    this.rec.truncate();
  }

  markUnsorted(): void {
    this.unsorted.add(this.binding);
  }

  /** The host clock as a serial, recorded as read. */
  readClock(): number | null {
    if (this.options.clockSerial !== null) this.rec.clock = this.options.clockText;
    return this.options.clockSerial;
  }
}
