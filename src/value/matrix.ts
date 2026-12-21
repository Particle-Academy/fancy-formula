import { idiv } from "../dates";
import { quoteSheet } from "../syntax/printer";
import { BLANK, type Scalar } from "./values";

/** Where a block sits on a sheet: the 1-based row and column of its top-left cell. */
export interface Origin {
  sheet: string;
  row: number;
  column: number;
}

/**
 * A rectangular block of scalar cells: a range read, an array literal, or a
 * computed array. Rows are 0-based here; everything a person or a trace sees is
 * 1-based and counts a header row, as INDEX numbers them.
 *
 * A name or cell READ is always a Matrix, 1x1 for a single cell, so aggregates
 * can tell a reference from a literal (H-12: SUM skips text inside a range but
 * coerces a literal).
 */
export class Matrix {
  constructor(
    /** Rectangular, at least 1x1. */
    readonly rows: Scalar[][],
    /** Set when the block is cell-bound, for absolute addresses in a trace. */
    readonly origin: Origin | null = null,
    /** The first row is a header row (declared on the input). */
    readonly header = false,
  ) {}

  static scalar(value: Scalar): Matrix {
    return new Matrix([[value]]);
  }

  get height(): number {
    return this.rows.length;
  }

  get width(): number {
    return this.rows[0]?.length ?? 0;
  }

  get size(): number {
    return this.height * this.width;
  }

  at(r: number, c: number): Scalar {
    return this.rows[r]?.[c] ?? BLANK;
  }

  first(): Scalar {
    return this.at(0, 0);
  }

  row(r: number): Scalar[] {
    return this.rows[r] ?? [];
  }

  column(c: number): Scalar[] {
    return this.rows.map((row) => row[c] ?? BLANK);
  }

  /** The cells of a single row or column; null for a 2-D block. */
  vector(): Scalar[] | null {
    if (this.width === 1) return this.column(0);
    return this.height === 1 ? this.row(0) : null;
  }

  /** Every cell, row-major. */
  *cells(): Generator<Scalar> {
    for (const row of this.rows) yield* row;
  }

  /** The absolute address of a 0-based cell, or null when not cell-bound. */
  address(r: number, c: number): string | null {
    if (this.origin === null) return null;
    const { sheet, row, column } = this.origin;
    return `${quoteSheet(sheet)}!${columnName(column + c)}${row + r}`;
  }

  /** A sub-block that keeps its origin, so a trace can still name cells. */
  slice(r: number, c: number, height: number, width: number): Matrix {
    const rows = Array.from({ length: height }, (_, i) =>
      Array.from({ length: width }, (_, j) => this.at(r + i, c + j)),
    );
    const origin = this.origin && {
      sheet: this.origin.sheet,
      row: this.origin.row + r,
      column: this.origin.column + c,
    };
    return new Matrix(rows, origin, this.header && r === 0);
  }
}

/** 1 is "A", 27 is "AA". */
export function columnName(column: number): string {
  let name = "";
  for (let n = column; n > 0; n = idiv(n - 1, 26)) {
    name = String.fromCharCode(65 + ((n - 1) % 26)) + name;
  }
  return name;
}
