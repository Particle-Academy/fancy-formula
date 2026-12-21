/**
 * Everything a request binds: inputs (by name or by cell), formulas (by name or
 * by cell), and `names` aliasing addresses. A cell nothing binds reads as
 * empty.
 *
 * Names resolve case-insensitively, as Sheets named ranges do, with an exact
 * match preferred; sheet names compare case-insensitively too.
 */
import { asciiUpper } from "../bytes";
import type { Formula } from "../formula";
import type { RefNode } from "../syntax/ast";
import { quoteSheet } from "../syntax/printer";
import { columnName, Matrix } from "../value/matrix";
import { BLANK, type Scalar, type Value } from "../value/values";
import { Address } from "./address";
import type { Input } from "./input";

/** A new Google Sheet's grid. */
const GRID_ROWS = 1000;
const GRID_COLUMNS = 26;

/** Concrete corners on one sheet. */
export interface Block {
  sheetKey: string;
  r1: number;
  c1: number;
  r2: number;
  c2: number;
}

export type Resolved = { kind: "input" | "formula" | "name"; binding: string };

export interface Problem {
  target: string;
  message: string;
}

/** Cells by sheet, row and column. */
class Grid<T> {
  private readonly sheets = new Map<string, Map<number, Map<number, T>>>();

  get(sheet: string, row: number, column: number): T | undefined {
    return this.sheets.get(sheet)?.get(row)?.get(column);
  }

  set(sheet: string, row: number, column: number, value: T): void {
    let rows = this.sheets.get(sheet);
    if (rows === undefined) this.sheets.set(sheet, (rows = new Map()));
    let columns = rows.get(row);
    if (columns === undefined) rows.set(row, (columns = new Map()));
    columns.set(column, value);
  }

  *on(sheet: string): Generator<[row: number, column: number, value: T]> {
    for (const [row, columns] of this.sheets.get(sheet) ?? []) {
      for (const [column, value] of columns) yield [row, column, value];
    }
  }
}

export class Workbook {
  /** Formula binding => its cell, or null for a name. */
  readonly formulaAt = new Map<string, Address | null>();
  readonly names = new Map<string, Address>();
  /** Formula binding => computed value. */
  readonly results = new Map<string, Value>();
  /** FORMULA_INPUT_INVALID diagnostics. */
  readonly problems: Problem[] = [];

  private readonly inputCells = new Grid<Scalar>();
  private readonly formulaCells = new Grid<string>();
  /** Sheet key => the name as first written. */
  private readonly sheetNames = new Map<string, string>();
  private readonly exact = new Map<string, Resolved>();
  private readonly folded = new Map<string, Resolved[]>();

  constructor(
    readonly inputs: ReadonlyMap<string, Input>,
    readonly formulas: ReadonlyMap<string, Formula>,
    names: readonly [string, unknown][],
  ) {
    for (const [binding, input] of inputs) {
      if (input.address === null) this.index(binding, "input");
      else this.place(input, input.address);
    }
    for (const binding of formulas.keys()) this.bindFormula(binding);
    for (const [name, target] of names) this.bindName(name, target);
  }

  private problem(target: string, message: string): void {
    this.problems.push({ target, message });
  }

  private index(binding: string, kind: Resolved["kind"]): void {
    const resolved = { kind, binding };
    this.exact.set(binding, resolved);
    const upper = asciiUpper(binding);
    this.folded.set(upper, [...(this.folded.get(upper) ?? []), resolved]);
  }

  private nameSheet(address: Address): string {
    const key = address.sheetKey;
    if (!this.sheetNames.has(key)) this.sheetNames.set(key, address.sheet);
    return key;
  }

  /** Write a cell-bound input into the grid; overlapping inputs must agree. */
  private place(input: Input, address: Address): void {
    const key = this.nameSheet(address);
    const rows = input.matrix?.rows ?? (input.present ? [[input.value]] : []);
    rows.forEach((cells, r) =>
      cells.forEach((value, c) => {
        const [row, column] = [address.r1 + r, address.c1 + c];
        const prior = this.inputCells.get(key, row, column);
        if (prior === undefined) this.inputCells.set(key, row, column, value);
        else if (prior !== value) {
          const at = `${quoteSheet(address.sheet)}!${columnName(column)}${row}`;
          this.problem(input.binding, `${input.binding} overlaps another input at ${at} and disagrees with it.`);
        }
      }),
    );
  }

  private bindFormula(binding: string): void {
    const address = Address.parse(binding);
    this.formulaAt.set(binding, address);
    if (address === null) {
      if (this.exact.has(binding)) {
        this.problem(binding, `${binding} is bound twice: as an input and as a formula.`);
      }
      this.index(binding, "formula");
      return;
    }
    if (!address.isCell) {
      this.problem(binding, `${binding} is a range; in P1 a formula binds to a name or to one cell.`);
      return;
    }
    const key = this.nameSheet(address);
    if (this.inputCells.get(key, address.r1, address.c1) !== undefined) {
      this.problem(binding, `${binding} is bound by an input and by a formula.`);
    }
    this.formulaCells.set(key, address.r1, address.c1, binding);
  }

  private bindName(name: string, target: unknown): void {
    const address = typeof target === "string" ? Address.parse(target) : null;
    if (address === null) {
      this.problem(name, `The name ${name} must alias a sheet-qualified cell or range.`);
    } else if (this.exact.has(name)) {
      this.problem(name, `${name} is declared as a name and as an input or formula.`);
    } else {
      this.names.set(name, address);
      this.index(name, "name");
    }
  }

  /** What a bare name means, or null for an unknown or ambiguous one. */
  resolve(name: string): Resolved | null {
    const exact = this.exact.get(name);
    if (exact !== undefined) return exact;
    const candidates = this.folded.get(asciiUpper(name)) ?? [];
    return candidates.length === 1 ? candidates[0] : null;
  }

  /**
   * A reference's concrete corners. An open column or row range (`B:B`, `1:1`)
   * spans the GRID, as in Sheets (captured, L-0016: ROWS(B:B) is 1000): a new
   * sheet's 1000 rows by 26 columns, grown to the bound cells that reach
   * further.
   */
  corners(ref: RefNode, sheet: string): Block {
    const sheetKey = asciiUpper(sheet);
    let { r1, c1, r2, c2 } = ref;
    if (r1 === null || r2 === null) {
      [r1, r2] = [1, GRID_ROWS];
      for (const [row, column] of this.bound(sheetKey)) {
        if (column >= c1! && column <= c2! && row > r2) r2 = row;
      }
    }
    if (c1 === null || c2 === null) {
      [c1, c2] = [1, GRID_COLUMNS];
      for (const [row, column] of this.bound(sheetKey)) {
        if (row >= r1 && row <= r2 && column > c2) c2 = column;
      }
    }
    return { sheetKey, r1, c1, r2, c2 };
  }

  private *bound(sheetKey: string): Generator<[row: number, column: number, value: unknown]> {
    yield* this.inputCells.on(sheetKey);
    yield* this.formulaCells.on(sheetKey);
  }

  /** Formula bindings whose cell lies inside the block. */
  formulasIn({ sheetKey, r1, c1, r2, c2 }: Block): string[] {
    const out: string[] = [];
    for (const [row, column, binding] of this.formulaCells.on(sheetKey)) {
      if (row >= r1 && row <= r2 && column >= c1 && column <= c2) out.push(binding);
    }
    return out;
  }

  /**
   * Read a block of cells. Formula cells read their computed value, so they
   * must have been evaluated first (topological order).
   */
  read(block: Block): Matrix {
    const { sheetKey, r1, c1, r2, c2 } = block;
    // By COUNT, not by comparing rows: past 2^53 a row plus one is the same row.
    const rows = Array.from({ length: r2 - r1 + 1 }, (_, r) =>
      Array.from({ length: c2 - c1 + 1 }, (_, c) => this.cell(sheetKey, r1 + r, c1 + c)),
    );
    const sheet = this.sheetNames.get(sheetKey) ?? sheetKey;
    return new Matrix(rows, { sheet, row: r1, column: c1 }, this.inputAt(block)?.header ?? false);
  }

  private cell(sheetKey: string, row: number, column: number): Scalar {
    const binding = this.formulaCells.get(sheetKey, row, column);
    if (binding === undefined) return this.inputCells.get(sheetKey, row, column) ?? BLANK;
    const value = this.results.get(binding) ?? BLANK;
    return value instanceof Matrix ? value.first() : value;
  }

  /** The input whose cells exactly cover this block, for its header and table metadata. */
  inputAt({ sheetKey, r1, c1, r2, c2 }: Block): Input | null {
    for (const input of this.inputs.values()) {
      const a = input.address;
      if (a === null || a.r1 !== r1 || a.c1 !== c1 || a.r2 !== r2 || a.c2 !== c2) continue;
      if (a.sheetKey === sheetKey) return input;
    }
    return null;
  }

  totalInputCells(): number {
    let n = 0;
    for (const input of this.inputs.values()) n += input.cellCount;
    return n;
  }
}

/** An address as a block. */
export function blockOf(a: Address): Block {
  return { sheetKey: a.sheetKey, r1: a.r1, c1: a.c1, r2: a.r2, c2: a.c2 };
}
