/**
 * Input constraints (SPEC.md section 8.2). The agent is never the validator.
 *
 * - `declaredProblems()`: the DECLARED shape, for `check()`: contradictions and
 *   dangling references, each a FORMULA_INPUT_INVALID diagnostic.
 * - `findViolations()`: the SUPPLIED values, for `evaluate()`, BEFORE any
 *   formula runs. Any violation refuses the whole request; `violationRefusal()`
 *   puts them in the one canonical order and applies the caps.
 *
 * Membership (oneOf, oneOfRange, requiredWhen, a column's oneOf and
 * oneOfColumn) uses the engine's own equality, so a constraint agrees with a
 * formula comparing the same values: numbers at 15 significant digits, text
 * case-insensitively, no equality across kinds, and an empty cell is never a
 * member of anything.
 */
import { isDigits } from "../bytes";
import { iso, isoDateTime, parseIso } from "../dates";
import { isContainer, member, quotedJson, valuesOf } from "../json";
import type { Violation } from "../types";
import type { Matrix } from "../value/matrix";
import {
  BLANK,
  compare,
  compareNumbers,
  ErrorValue,
  identity,
  toJson,
  type Scalar,
} from "../value/values";
import { columnRules, convert, type Input } from "./input";
import type { Problem } from "./workbook";

/** Inputs by binding, in UTF-8 byte order: never declaration order. */
export type Inputs = ReadonlyMap<string, Input>;

const NUMERIC = ["number", "percent", "money"];
const DATES = ["date", "datetime"];
const isNumeric = (type: string | null): boolean => type !== null && NUMERIC.includes(type);
const isDated = (type: string | null): boolean => type !== null && DATES.includes(type);

const isoText = (text: string): number | null => parseIso(text, text.includes("T"));
/** A member as PHP casts it to a string: how a column key or an input name is read. */
const text = (v: unknown): string => (v === undefined || v === null ? "" : String(v));
/** A list member; a lone scalar counts as a list of one. */
const list = (v: unknown): unknown[] => (isContainer(v) ? valuesOf(v) : v === undefined || v === null ? [] : [v]);
const present = (v: unknown): boolean => v !== undefined && v !== null;

// ------------------------------------------------------------------ declared

export function declaredProblems(inputs: Inputs): Problem[] {
  const problems: Problem[] = [];
  for (const [binding, input] of inputs) {
    const c = input.constraints;
    const say = (message: string): void => void problems.push({ target: binding, message });

    if (!input.isRange) {
      declaredBounds(c, isDated(input.type), say, binding);
      for (const rule of ["indexInto", "oneOfRange"]) {
        const target = member(c, rule);
        if (present(target) && !inputs.get(text(target))?.isRange) {
          say(`${binding}'s ${rule} names ${text(target)}, which is not a declared range or table input.`);
        }
      }
    }
    const requiredWhen = member(c, "requiredWhen");
    if (isContainer(requiredWhen)) declaredRequiredWhen(binding, requiredWhen, inputs, say);
    if (input.isRange) {
      for (const [key, rule] of columnRules(input)) declaredColumn(input, key, rule, inputs, say);
    }
  }
  return problems;
}

type Say = (message: string) => void;

function declaredBounds(c: unknown, dates: boolean, say: Say, what: string): void {
  const read = (v: unknown): number | null =>
    dates ? (typeof v === "string" ? isoText(v) : null) : typeof v === "number" ? v : null;
  const [minRaw, maxRaw] = [member(c, "min"), member(c, "max")];
  const [min, max] = [read(minRaw), read(maxRaw)];
  if (dates && ((minRaw !== undefined && min === null) || (maxRaw !== undefined && max === null))) {
    say(`${what} has a bound that is not a real date.`);
  }
  if (min !== null && max !== null && min > max) say(`${what} has min above max.`);
  const oneOf = member(c, "oneOf");
  if (!isContainer(oneOf)) return;
  for (const allowed of valuesOf(oneOf)) {
    const v = read(allowed);
    if (v !== null && ((min !== null && v < min) || (max !== null && v > max))) {
      say(`${what} lists ${quotedJson(allowed)} in oneOf, outside its min..max.`);
    }
  }
}

function declaredRequiredWhen(binding: string, rule: unknown, inputs: Inputs, say: Say): void {
  const named = member(rule, "input");
  const controller = typeof named === "string" ? named : "";
  const target = inputs.get(controller);
  if (target === undefined) {
    return say(`${binding}'s requiredWhen names ${controller}, which is not a declared input.`);
  }
  if (controller === binding) return say(`${binding}'s requiredWhen names the input itself.`);
  if (target.isRange) {
    return say(`${binding}'s requiredWhen names ${controller}, a range; a controller is a scalar.`);
  }
  const own = member(target.constraints, "oneOf");
  const allowed = isContainer(own) ? new Members(valuesOf(own), target.type) : null;
  for (const listed of list(member(rule, "oneOf"))) {
    const v = convert(target.type, listed);
    if (v === null) {
      say(
        `${binding}'s requiredWhen lists ${quotedJson(listed)}, which ${controller} (${target.type}) can never hold.`,
      );
    } else if (allowed !== null && !allowed.has(v)) {
      say(`${binding}'s requiredWhen lists ${quotedJson(listed)}, outside ${controller}'s own oneOf.`);
    }
  }
}

function declaredColumn(input: Input, key: string, rule: unknown, inputs: Inputs, say: Say): void {
  const { binding } = input;
  let index = isDigits(key) ? Number(key) : null;
  if (index === null && input.type === "range" && !input.header) {
    return say(`${binding} names column "${key}" by header, and it has no header row.`);
  }
  if (index === null && input.matrix !== null && input.header) index = headerIndex(input.matrix, key);
  if (index !== null && input.columns !== null && index > input.columns.length) {
    return say(`${binding} has a rule for column ${key}, past its ${input.columns.length} declared columns.`);
  }
  if (!isContainer(rule)) return;

  const type = index === null ? null : input.columnType(index - 1);
  for (const name of ["integer", "min", "max"]) {
    const value = member(rule, name);
    if (value === undefined) continue;
    if (input.columns === null) {
      say(`${binding} column ${key} has \`${name}\`, and the column has no declared type to compare.`);
      continue;
    }
    // A header key that cannot resolve without data has no type to check yet.
    if (type === null) continue;
    const holds = name !== "integer" && typeof value === "string" ? isDated(type) : isNumeric(type);
    if (!holds) say(`${binding} column ${key} has \`${name}\`, and its declared type ${type} cannot hold it.`);
  }
  declaredBounds(rule, isDated(type), say, `${binding} column ${key}`);

  const oneOf = member(rule, "oneOfColumn");
  if (!isContainer(oneOf)) return;
  const targetName = columnTarget(oneOf, binding);
  if (!inputs.get(targetName)?.isRange) {
    return say(
      `${binding} column ${key}'s oneOfColumn names ${targetName}, which is not a declared range or table input.`,
    );
  }
  const column = member(oneOf, "column");
  if (targetName === binding && (text(column) === key || column === index) && !present(member(oneOf, "where"))) {
    say(
      `${binding} column ${key}'s oneOfColumn points at its own column with no \`where\`, so it can never fail.`,
    );
  }
}

/** The input a oneOfColumn reads: the one it names, or the input the rule is on. */
function columnTarget(oneOf: unknown, binding: string): string {
  const named = member(oneOf, "input");
  return typeof named === "string" ? named : binding;
}

// ------------------------------------------------------------------ supplied

/** Every violation in the supplied values, in no particular order. */
export function findViolations(inputs: Inputs): Violation[] {
  const out: Violation[] = [];
  for (const [binding, input] of inputs) {
    if (!input.present) absent(input, inputs, out);
    else if (input.matrix !== null) rangeViolations(input, input.matrix, inputs, out);
    else scalarViolations(input, inputs, (rule, rest) => out.push({ input: binding, rule, ...rest }));
  }
  return out;
}

function absent(input: Input, inputs: Inputs, out: Violation[]): void {
  const c = input.constraints;
  if (member(c, "required") === true) {
    out.push({ input: input.binding, rule: "required" });
    return;
  }
  const rule = member(c, "requiredWhen");
  if (!isContainer(rule)) return;
  const controller = inputs.get(text(member(rule, "input")));
  if (controller === undefined || !controller.present || controller.isRange) return;
  if (!new Members(list(member(rule, "oneOf")), controller.type).has(controller.value)) return;
  out.push({
    input: input.binding,
    rule: "requiredWhen",
    when: { input: controller.binding, value: canonical(controller.value, controller.type) },
  });
}

type Rest = Omit<Violation, "input" | "rule">;

function scalarViolations(
  input: Input,
  inputs: Inputs,
  add: (rule: Violation["rule"], rest: Rest) => void,
): void {
  const c = input.constraints;
  const v = input.value;
  const got = canonical(v, input.type);
  if (member(c, "integer") === true && typeof v === "number" && !Number.isInteger(v)) add("integer", { got });
  for (const rule of ["min", "max"] as const) {
    const bound = member(c, rule);
    if (outside(v, bound, rule)) add(rule, { [rule]: bound, got });
  }
  const oneOf = member(c, "oneOf");
  if (isContainer(oneOf) && !new Members(valuesOf(oneOf), input.type).has(v)) {
    add("oneOf", { allowed: valuesOf(oneOf), got });
  }
  const indexInto = member(c, "indexInto");
  if (present(indexInto)) {
    const rows = inputs.get(text(indexInto))?.matrix?.height ?? 0;
    if (typeof v !== "number" || !Number.isInteger(v) || v < 1 || v > rows) {
      add("indexInto", { got, range: text(indexInto), min: 1, max: rows });
    }
  }
  const oneOfRange = member(c, "oneOfRange");
  if (present(oneOfRange)) {
    const target = inputs.get(text(oneOfRange));
    const wanted = identity(v);
    const found =
      wanted !== null &&
      target?.matrix?.rows.some((row, r) => !(r === 0 && target.header) && row.some((x) => identity(x) === wanted));
    if (!found) add("oneOfRange", { got, range: text(oneOfRange) });
  }
}

/** Is a number past a bound? A bound that does not read is no bound. */
function outside(v: Scalar, bound: unknown, side: "min" | "max"): boolean {
  if (typeof v !== "number") return false;
  const limit = typeof bound === "string" ? isoText(bound) : typeof bound === "number" ? bound : null;
  if (limit === null) return false;
  const c = compareNumbers(v, limit);
  return side === "min" ? c < 0 : c > 0;
}

function rangeViolations(input: Input, m: Matrix, inputs: Inputs, out: Violation[]): void {
  const { binding: name, constraints: c } = input;
  const columns = member(c, "columns");
  const declared = isContainer(columns) ? valuesOf(columns).length : null;

  // Cells that do not fit their column: `columns` when the constraint declares
  // them, `type` when only the top-level typing does.
  for (const { row, column, raw, type } of input.mismatches) {
    out.push({
      input: name,
      rule: declared === null ? "type" : "columns",
      row,
      column,
      got: raw,
      allowed: type,
      ...header(input, column),
    });
  }
  if (declared !== null && declared !== m.width) {
    out.push({ input: name, rule: "columns", allowed: declared, got: m.width });
  }
  const key = member(c, "key");
  if (isContainer(key)) keyViolations(input, m, key, out);
  for (const [column, rule] of columnRules(input)) columnViolations(input, m, column, rule, inputs, out);
}

function keyViolations(input: Input, m: Matrix, key: unknown, out: Violation[]): void {
  const { binding: name } = input;
  const column = Math.trunc(Number(member(key, "column") ?? 1));
  if (column > m.width) {
    out.push({ input: name, rule: "columns", column });
    return;
  }
  const sorted = member(key, "sorted") ?? null;
  const unique = member(key, "unique") === true;
  const seen = new Set<unknown>();
  let previous: Scalar | null = null;
  for (let r = input.header ? 1 : 0; r < m.height; r++) {
    const cell = m.at(r, column - 1);
    if (cell === BLANK || cell instanceof ErrorValue) continue;
    if (sorted !== null && previous !== null) {
      const order = compare(previous, cell);
      if (sorted === "ascending" ? order > 0 : order < 0) {
        out.push({ input: name, rule: "key.sorted", row: r + 1 });
      }
    }
    if (unique) {
      const id = identity(cell);
      if (seen.has(id)) out.push({ input: name, rule: "key.unique", row: r + 1, got: toJson(cell) });
      seen.add(id);
    }
    previous = cell;
  }
}

function columnViolations(
  input: Input,
  m: Matrix,
  key: string,
  rule: unknown,
  inputs: Inputs,
  out: Violation[],
): void {
  const { binding: name } = input;
  const index = resolveColumn(input, m, key);
  if (typeof index !== "number") {
    out.push({ input: name, rule: "columns", ...index });
    return;
  }
  const type = input.columnType(index - 1) ?? "any";
  const oneOfRaw = member(rule, "oneOf");
  const oneOf = isContainer(oneOfRaw) ? new Members(valuesOf(oneOfRaw), type) : null;
  const columnRaw = member(rule, "oneOfColumn");
  const target = columnTarget(columnRaw, name);
  let allowed: Set<unknown> | null = null;
  if (isContainer(columnRaw)) {
    const set = columnSet(inputs.get(target), columnRaw);
    if (!(set instanceof Set)) {
      out.push({ input: name, rule: "columns", ...set });
      return;
    }
    allowed = set;
  }

  const required = member(rule, "required") === true;
  const integer = member(rule, "integer") === true;
  for (let r = input.header ? 1 : 0; r < m.height; r++) {
    const cell = m.at(r, index - 1);
    const add = (broken: Violation["rule"], rest: Rest = {}): void => {
      out.push({ input: name, row: r + 1, column: index, rule: broken, ...rest, ...header(input, index) });
    };
    if (cell === BLANK) {
      if (required) add("column.required");
      continue;
    }
    const got = canonical(cell, type);
    if (integer && !Number.isInteger(cell)) add("column.integer", { got });
    for (const side of ["min", "max"] as const) {
      const bound = member(rule, side);
      if (outside(cell, bound, side)) add(`column.${side}`, { [side]: bound, got });
    }
    if (oneOf !== null && !oneOf.has(cell)) add("column.oneOf", { allowed: valuesOf(oneOfRaw), got });
    if (allowed !== null && (cell instanceof ErrorValue || !allowed.has(identity(cell)))) {
      add("column.oneOfColumn", { got, range: target });
    }
  }
}

/**
 * The identities of a target column's values among the data rows `where`
 * admits, or the `columns` violation members when a column does not resolve.
 */
function columnSet(target: Input | undefined, rule: unknown): Set<unknown> | Unresolved {
  const m = target?.matrix ?? null;
  if (target === undefined || m === null) return new Set();
  const column = resolveColumn(target, m, text(member(rule, "column")));
  if (typeof column !== "number") return column;
  const where = member(rule, "where");
  let admits = (_row: number): boolean => true;
  if (isContainer(where)) {
    const filter = resolveColumn(target, m, text(member(where, "column")));
    if (typeof filter !== "number") return filter;
    const members = new Members(list(member(where, "oneOf")), target.columnType(filter - 1) ?? "any");
    admits = (row) => members.has(m.at(row, filter - 1));
  }
  const set = new Set<unknown>();
  for (let r = target.header ? 1 : 0; r < m.height; r++) {
    if (!admits(r)) continue;
    const id = identity(m.at(r, column - 1));
    if (id !== null) set.add(id);
  }
  return set;
}

type Unresolved = { column: number } | { header: string };

/** A column key against the SUPPLIED data: a 1-based index, or why it does not resolve. */
function resolveColumn(input: Input, m: Matrix, key: string): number | Unresolved {
  if (isDigits(key)) {
    const index = Number(key);
    return index >= 1 && index <= m.width ? index : { column: index };
  }
  return (input.header ? headerIndex(m, key) : null) ?? { header: key };
}

/** The 1-based column whose header is exactly `name`; null when none or several. */
function headerIndex(m: Matrix, name: string): number | null {
  const first = m.row(0).indexOf(name);
  return first < 0 || m.row(0).includes(name, first + 1) ? null : first + 1;
}

function header(input: Input, column: number): { header?: string } {
  const name = input.header ? input.matrix?.at(0, column - 1) : undefined;
  return typeof name === "string" ? { header: name } : {};
}

/**
 * Engine-equality membership of a declared list. Each listed value is read as
 * the declared type would read it (a date as its serial, "5%" as 0.05).
 */
class Members {
  private readonly identities = new Set<unknown>();

  constructor(listed: unknown[], type: string) {
    for (const item of listed) {
      const v =
        typeof item !== "string"
          ? item
          : isDated(type)
            ? isoText(item)
            : type === "percent"
              ? convert("percent", item)
              : item;
      if (typeof v === "number" || typeof v === "string" || typeof v === "boolean") {
        this.identities.add(identity(v));
      }
    }
  }

  has(v: Scalar): boolean {
    const id = identity(v);
    return id !== null && this.identities.has(id);
  }
}

/** A value as a violation reports it: dates as their canonical strings. */
function canonical(v: Scalar, type: string): string | number | boolean | null {
  if (typeof v === "number" && type === "date") return iso(v) ?? toJson(v);
  if (typeof v === "number" && type === "datetime") return isoDateTime(v) ?? toJson(v);
  return toJson(v);
}
