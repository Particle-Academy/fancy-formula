/** The wire shapes, as `schema/*.schema.json` states them (spec version 1). */
import type { CheckErrorCode, LimitCode, ParseCode, WarningCode } from "./errors";
import type { LimitValues } from "./limits";
import type { Rule } from "./violations";

// ------------------------------------------------------------------- request

export type ScalarType = "number" | "percent" | "money" | "text" | "boolean" | "date" | "datetime";
export type ColumnType = ScalarType | "any";
type Json = string | number | boolean | null;

export interface RequiredWhen {
  input: string;
  oneOf: (string | number | boolean)[];
}

export interface ScalarConstraints {
  required?: boolean;
  requiredWhen?: RequiredWhen;
  integer?: boolean;
  min?: number | string;
  max?: number | string;
  oneOf?: (string | number | boolean)[];
  indexInto?: string;
  oneOfRange?: string;
}

export interface ColumnConstraint {
  required?: boolean;
  integer?: boolean;
  min?: number | string;
  max?: number | string;
  oneOf?: (string | number | boolean)[];
  oneOfColumn?: {
    input?: string;
    column: number | string;
    where?: { column: number | string; oneOf: (string | number | boolean)[] };
  };
}

export interface RangeConstraints {
  required?: boolean;
  requiredWhen?: RequiredWhen;
  columns?: ColumnType[];
  key?: { column: number; sorted?: "ascending" | "descending"; unique?: boolean };
  columnConstraints?: Record<string, ColumnConstraint>;
}

export interface ScalarInput {
  type: ScalarType;
  value?: string | number | boolean;
  currency?: string;
  constraints?: ScalarConstraints;
}

export type RangeCell = Json | { type: ScalarType; value: string | number | boolean } | { t: string; v?: Json };

export interface RangeInput {
  type: "range";
  rows?: RangeCell[][];
  header?: boolean;
  columns?: ColumnType[];
  currency?: string;
  maxRows?: number;
  constraints?: RangeConstraints;
}

export interface TableInput {
  type: "table";
  /** An exchange `table` item, as-is. */
  table?: object;
  constraints?: RangeConstraints;
}

export type InputDeclaration = ScalarInput | RangeInput | TableInput;

export interface OutputDeclaration {
  type?: ScalarType | "array";
  currency?: string;
  columns?: ColumnType[];
  maxRows?: number;
}

export type TraceLevel = "none" | "lookups" | "full";

export interface FormulaRequest {
  version: 1;
  formulas: Record<string, string>;
  inputs?: Record<string, InputDeclaration>;
  names?: Record<string, string>;
  outputs?: Record<string, OutputDeclaration>;
  trace?: TraceLevel;
  limits?: Partial<LimitValues>;
}

// ------------------------------------------------------------------- values

export type ErrorCode = "#N/A" | "#DIV/0!" | "#VALUE!" | "#REF!" | "#NAME?" | "#NUM!" | "#NULL!" | "#ERROR!";

export interface NumberFormat {
  kind: "date" | "datetime" | "percent" | "currency";
  currency?: string;
}

/** One cell in the exchange cell vocabulary. A spreadsheet error is a VALUE. */
export type ScalarCell =
  | { t: "number"; v: number; format?: NumberFormat }
  | { t: "string"; v: string }
  | { t: "bool"; v: boolean }
  | { t: "error"; v: ErrorCode; detail?: string }
  | { t: "empty" };

export type Cell = ScalarCell | { t: "array"; rows: ScalarCell[][] };

// ------------------------------------------------------------------- reports

export interface Diagnostic {
  code: ParseCode | CheckErrorCode | WarningCode;
  severity: "error" | "warning";
  target: string;
  /** A UTF-8 byte offset into the target's formula. */
  offset?: number;
  message: string;
  related?: string[];
}

export interface FormulaReferences {
  names: string[];
  cells: string[];
  ranges: string[];
  functions: string[];
  volatile: string[];
  external: string[];
  /** INDIRECT or OFFSET appears. */
  dynamic: boolean;
}

export interface CheckReport {
  ok: boolean;
  engine: string;
  spec: string;
  diagnostics: Diagnostic[];
  references?: Record<string, FormulaReferences>;
}

export interface TraceRead {
  ref: string;
  kind: "name" | "cell" | "range";
  source: "input" | "formula";
  value?: Cell;
  shape?: [rows: number, columns: number];
  digest?: string;
}

export interface TracePosition {
  row: number;
  key: unknown;
}

export interface TraceLookup {
  key: Cell;
  range: string;
  match: null | {
    row: number;
    column: number;
    cell: string | null;
    rowValues?: unknown[];
    header?: unknown[] | null;
  };
  bracket?: { from: TracePosition; to: TracePosition | null };
  returned?: { row: number; column: number; value: Cell };
  sorted: boolean;
  probes: number;
}

export interface TraceCriteria {
  criteria: string;
  parsed: { op: string; value: unknown; wildcard?: boolean };
  matchedRows: number[];
}

export interface TraceStep {
  id: number;
  fn: string;
  /** [start, end) UTF-8 byte span in the trace's `formula`. */
  span: [number, number];
  mode?: "exact" | "approximate" | "wildcard" | "reverse";
  lookup?: TraceLookup;
  criteria?: TraceCriteria[];
  result: Cell;
}

export interface TraceExternal {
  fn: string;
  args: ScalarCell[];
  response: ScalarCell;
  elapsedMs?: number;
}

export interface Trace {
  formula: string;
  value: Cell;
  reads: TraceRead[];
  dependsOn: string[];
  steps: TraceStep[];
  volatile: { clock: string | null; randomDraws: number };
  external: TraceExternal[];
  truncated: boolean;
  formulaMetadataIgnored?: string[];
}

export interface Violation {
  input: string;
  rule: Rule;
  row?: number;
  column?: number;
  header?: string;
  got?: unknown;
  allowed?: unknown;
  min?: unknown;
  max?: unknown;
  range?: string;
  when?: { input: string; value: unknown };
}

export interface EvaluationSuccess {
  ok: true;
  engine: string;
  spec: string;
  fingerprint: string;
  results: Record<string, { value: Cell; display?: string }>;
  traces: Record<string, Trace>;
  warnings: Diagnostic[];
}

export interface CheckRefusal {
  ok: false;
  code: "FORMULA_CHECK_FAILED";
  message: string;
  diagnostics: Diagnostic[];
}

export interface ConstraintRefusal {
  ok: false;
  code: "FORMULA_INPUT_CONSTRAINT";
  message: string;
  violations: Violation[];
  truncatedViolations?: Record<string, number>;
  truncatedByRequestCap?: number;
}

export interface LimitAbort {
  ok: false;
  code: LimitCode;
  message: string;
  limit?: number;
  /** The binding being evaluated when the limit broke. */
  at?: string;
}

/** Exactly one of these, never a partial success. Branch on `ok`, then on `code`. */
export type Evaluation = EvaluationSuccess | CheckRefusal | ConstraintRefusal | LimitAbort;
