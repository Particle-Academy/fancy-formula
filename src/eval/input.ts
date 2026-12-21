/**
 * One input declaration, converted (SPEC.md section 8.1). Input values are
 * DATA: a text value is never handed to the lexer, here or anywhere.
 *
 * Nothing here trusts the request's shape: it arrives as JSON somebody else
 * wrote, so every member is read as `unknown` and an unfit one is a problem or
 * is ignored, never a crash.
 */
import { parseIso } from "../dates";
import { echoNumber, entries, isContainer, listOf, member, plainJson, valuesOf } from "../json";
import { MAX_INPUT_CELLS } from "../limits";
import type { NumberFormat } from "../types";
import { Matrix } from "../value/matrix";
import { BLANK, ErrorValue, isErrorCode, type Scalar } from "../value/values";
import { Address } from "./address";

const SCALAR_TYPES = ["number", "percent", "money", "text", "boolean", "date", "datetime"];

/** A range cell that did not fit its column's type. Row and column are 1-based, a header row counted. */
export interface Mismatch {
  row: number;
  column: number;
  raw: unknown;
  type: string;
}

export class Input {
  readonly type: string;
  readonly currency: string | null;
  readonly address: Address | null;
  readonly constraints: unknown;
  /** The input was supplied (`value`, `rows` or `table` present). */
  present = false;
  /** A scalar input's value; BLANK when absent. */
  value: Scalar = BLANK;
  /** A range or table input's cells; null when absent. */
  matrix: Matrix | null = null;
  header = false;
  /** The column types cells were converted with. */
  columns: unknown[] | null = null;
  /** Output format for a number read straight from this input. */
  format: NumberFormat | null = null;
  readonly mismatches: Mismatch[] = [];
  formulaMetadataIgnored = false;
  /** Structural problems: FORMULA_INPUT_INVALID diagnostics. */
  readonly problems: string[] = [];
  /** FORMULA_PERCENT_SUSPICIOUS messages. */
  readonly suspicious: string[] = [];

  constructor(
    readonly binding: string,
    private readonly decl: unknown,
  ) {
    const type = member(decl, "type");
    const currency = member(decl, "currency");
    this.type = typeof type === "string" ? type : "";
    this.currency = typeof currency === "string" ? currency : null;
    this.constraints = member(decl, "constraints");
    this.address = Address.parse(binding);
    if (this.type === "range") this.readRange();
    else if (this.type === "table") this.readTable();
    else if (SCALAR_TYPES.includes(this.type)) this.readScalar();
    else this.problems.push(`${binding} has no known input type.`);
  }

  get isRange(): boolean {
    return this.type === "range" || this.type === "table";
  }

  /** Cells this input occupies, for maxInputCells. */
  get cellCount(): number {
    return this.matrix?.size ?? (this.present ? 1 : 0);
  }

  /** A column's declared type by 0-based position. */
  columnType(c: number): string | null {
    const type = this.columns?.[c];
    return typeof type === "string" ? type : null;
  }

  private readScalar(): void {
    this.format = formatFor(this.type, this.currency);
    const raw = member(this.decl, "value");
    if (raw === undefined) return;
    this.present = true;
    const converted = convert(this.type, raw);
    if (converted === null) {
      this.problems.push(
        `${this.binding} is declared ${this.type}, and ${plainJson(raw)} does not fit that type.`,
      );
      return;
    }
    this.value = converted;
    if (this.type === "percent" && typeof raw === "number" && raw > 1) {
      const [as, percent] = [echoNumber(raw), echoNumber(raw / 100)];
      this.suspicious.push(
        `${this.binding} is a percent declared as ${as}; did you mean ${percent} or "${as}%"?`,
      );
    }
    if (this.address !== null && !this.address.isCell) {
      this.problems.push(`${this.binding} is a range address, and a ${this.type} input binds one cell.`);
    }
  }

  private readRange(): void {
    this.header = member(this.decl, "header") === true;
    const top = columnList(member(this.decl, "columns"));
    const declared = columnList(member(this.constraints, "columns"));
    this.columns = top ?? declared;
    if (top !== null && declared !== null && plainJson(top) !== plainJson(declared)) {
      this.problems.push(
        `${this.binding} declares \`columns\` and \`constraints.columns\` differently; they must be equal.`,
      );
    }

    const raw = member(this.decl, "rows");
    if (raw === undefined) return;
    const rows = listOf(raw);
    if (rows === null || rows.length === 0) {
      this.problems.push(`${this.binding} needs \`rows\`: a non-empty list of rows.`);
      return;
    }
    const cells: unknown[][] = [];
    for (const item of rows) {
      const row = listOf(item);
      if (row === null || row.length === 0) {
        this.problems.push(`${this.binding} has a row that is not a non-empty list.`);
        return;
      }
      cells.push(row);
      if (row.length !== cells[0].length) {
        this.problems.push(
          `${this.binding} is not rectangular: every row must have ${cells[0].length} cells.`,
        );
        return;
      }
    }
    this.present = true;
    this.matrix = this.convertRows(cells);
  }

  /**
   * An exchange `table` item: spans flatten into the anchor cell, covered slots
   * are empty, and a cell's `formula` metadata is IGNORED (and recorded).
   */
  private readTable(): void {
    this.columns = columnList(member(this.constraints, "columns"));
    const table = member(this.decl, "table");
    if (table === undefined) return;
    const rows = valuesOf(member(table, "rows"));
    if (rows.length === 0) {
      this.problems.push(`${this.binding} is a table input without \`rows\`.`);
      return;
    }
    const headerRows = member(table, "headerRows");
    this.header = Number.isInteger(headerRows) && (headerRows as number) > 0;

    const grid = this.layOut(rows);
    if (grid === null) return;
    this.present = true;
    this.matrix = this.convertRows(grid);
  }

  /** The table's cells on a rectangular grid, null where a span covers; null after recording a problem. */
  private layOut(rows: unknown[]): unknown[][] | null {
    const problem = (message: string): null => {
      this.problems.push(`${this.binding} ${message}`);
      return null;
    };
    const covered = Array.from({ length: rows.length + 1 }, () => new Set<number>());
    let slots = 0;
    const grid: unknown[][] = [];
    for (const [r, row] of rows.entries()) {
      const cells = valuesOf(member(row, "cells"));
      if (cells.length === 0) return problem("has a table row without cells.");
      const out: unknown[] = [];
      const skipCovered = (): void => {
        while (covered[r].has(out.length)) out.push(null);
      };
      for (const cell of cells) {
        skipCovered();
        if (!isContainer(cell)) return problem("has a table cell that is not an object.");
        if (member(cell, "formula") !== undefined) this.formulaMetadataIgnored = true;
        const c = out.length;
        out.push(exchangeCell(cell));
        // One row past the last is enough to know a span reaches below it.
        const height = Math.min(span(cell, "rowSpan"), rows.length - r + 1);
        const width = span(cell, "colSpan");
        slots += height * width;
        if (slots > MAX_INPUT_CELLS) {
          return problem(`lays out to more than ${MAX_INPUT_CELLS} cells.`);
        }
        for (let dr = 0; dr < height; dr++) {
          for (let dc = dr === 0 ? 1 : 0; dc < width; dc++) covered[r + dr].add(c + dc);
        }
      }
      skipCovered();
      grid.push(out);
      if (out.length !== grid[0].length) return problem(`does not lay out to a rectangle at row ${r + 1}.`);
    }
    if (covered[rows.length].size > 0) return problem("has a span reaching below its last row.");
    return grid;
  }

  private convertRows(rows: unknown[][]): Matrix {
    const { address } = this;
    const [height, width] = [rows.length, rows[0].length];
    if (address !== null && this.type === "range" && (address.height !== height || address.width !== width)) {
      this.problems.push(
        `${this.binding} covers ${address.height}x${address.width} cells, and its rows are ${height}x${width}.`,
      );
    }
    const cells = rows.map((row, r) =>
      row.map((raw, c): Scalar => {
        if (r === 0 && this.header) return plainCell(raw) ?? BLANK;
        const type = this.columnType(c) ?? "any";
        const value = convertCell(raw, type);
        if (value !== null) return value;
        this.mismatches.push({ row: r + 1, column: c + 1, raw, type });
        return plainCell(raw) ?? ErrorValue.value("This cell does not fit its column type.");
      }),
    );
    const origin = address && { sheet: address.sheet, row: address.r1, column: address.c1 };
    return new Matrix(cells, origin, this.header);
  }
}

const columnList = (v: unknown): unknown[] | null => (isContainer(v) ? valuesOf(v) : null);

function span(cell: unknown, name: string): number {
  const n = member(cell, name);
  return Number.isInteger(n) ? Math.max(1, n as number) : 1;
}

/** An exchange cell as the range-cell vocabulary's `{t, v}`, its metadata dropped. */
function exchangeCell(cell: unknown): unknown {
  const v = member(cell, "v");
  const t = member(cell, "t") ?? "empty";
  return v === undefined ? { t } : { t, v };
}

const has = (v: unknown, key: string): boolean => (member(v, key) ?? null) !== null;

/** A cell taken at face value, without a column type: strings are text. */
function plainCell(raw: unknown): Scalar | null {
  if (raw === null || raw === undefined) return BLANK;
  if (typeof raw === "boolean" || typeof raw === "string") return raw;
  if (typeof raw === "number") return number(raw);
  if (has(raw, "t")) return fromExchange(raw);
  return has(raw, "type") ? convert(member(raw, "type"), member(raw, "value")) : null;
}

/** A range cell converted to its column type; null when it does not fit. */
function convertCell(raw: unknown, type: string): Scalar | null {
  if (raw === null || raw === undefined) return BLANK;
  if (isContainer(raw)) {
    const value = has(raw, "t") ? fromExchange(raw) : convert(member(raw, "type"), member(raw, "value"));
    return value === null || value === BLANK || fits(value, raw, type) ? value : null;
  }
  return type === "any" ? plainCell(raw) : convert(type, raw);
}

/** Does an already-typed cell fit a column type? */
function fits(value: Scalar, raw: unknown, type: string): boolean {
  const declared = member(raw, "type") ?? member(raw, "t");
  switch (type) {
    case "any":
      return true;
    case "number":
    case "percent":
    case "money":
      return typeof value === "number" && ["number", "percent", "money"].includes(declared as string);
    case "date":
    case "datetime":
      return typeof value === "number";
    case "text":
      return typeof value === "string";
    case "boolean":
      return typeof value === "boolean";
    default:
      return false;
  }
}

/** A finite number, or null: NaN and infinity cannot arrive in JSON, but can in a JavaScript object. */
const number = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : null);

/** An exchange cell `{t, v}` as an internal scalar; null when malformed. */
export function fromExchange(cell: unknown): Scalar | null {
  const v = member(cell, "v");
  switch (member(cell, "t")) {
    case "empty":
      return BLANK;
    case "string":
      return typeof v === "string" ? v : null;
    case "number":
      return number(v);
    case "bool":
      return typeof v === "boolean" ? v : null;
    case "date":
    case "datetime":
      return typeof v === "string" ? parseIso(v, member(cell, "t") === "datetime") : null;
    case "error":
      return isErrorCode(v) ? new ErrorValue(v) : null;
    default:
      return null;
  }
}

const DECIMAL = /^-?[0-9]+(?:\.[0-9]+)?\n?$/;
const PERCENT = /^(-?[0-9]+(?:\.[0-9]+)?)%\n?$/;

/**
 * A value of a declared scalar type (SPEC.md 8.1), or null when it does not
 * fit. Text is returned as given: it is data, never parsed.
 */
export function convert(type: unknown, raw: unknown): Scalar | null {
  switch (type) {
    case "number":
    case "money":
      return typeof raw === "string" ? (DECIMAL.test(raw) ? number(Number(raw)) : null) : number(raw);
    case "percent": {
      if (typeof raw !== "string") return number(raw);
      const m = PERCENT.exec(raw);
      return m === null ? null : number(Number(m[1]) / 100);
    }
    case "text":
      return typeof raw === "string" ? raw : null;
    case "boolean":
      return typeof raw === "boolean" ? raw : null;
    case "date":
    case "datetime":
      return typeof raw === "string" ? parseIso(raw, type === "datetime") : null;
    default:
      return null;
  }
}

export function formatFor(type: string, currency: string | null): NumberFormat | null {
  switch (type) {
    case "percent":
    case "date":
    case "datetime":
      return { kind: type };
    case "money":
      return currency === null ? null : { kind: "currency", currency };
    default:
      return null;
  }
}

/** The names of an input's column rules, with each rule. */
export function columnRules(input: Input): [key: string, rule: unknown][] {
  return entries(member(input.constraints, "columnConstraints"));
}
