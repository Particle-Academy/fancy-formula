import { asciiUpper } from "../bytes";
import { columnNumber } from "../syntax/lexer";

// `\n?`: PHP's `$` matches before a final newline.
const ADDRESS =
  /^(?:'((?:[^']|'')+)'|([A-Za-z_][A-Za-z0-9_]*))!\$?([A-Za-z]{1,3})\$?([0-9]{1,7})(?::\$?([A-Za-z]{1,3})\$?([0-9]{1,7}))?\n?$/;

/**
 * A sheet-qualified cell or rectangular range, as a binding or a `names`
 * target: `Sheet!A1`, `'My Sheet'!A1:B5`. `$` markers are accepted and ignored.
 */
export class Address {
  private constructor(
    readonly sheet: string,
    readonly r1: number,
    readonly c1: number,
    readonly r2: number,
    readonly c2: number,
  ) {}

  static parse(text: string): Address | null {
    const m = ADDRESS.exec(text);
    if (m === null) return null;
    const sheet = m[1] === undefined ? m[2] : m[1].replaceAll("''", "'");
    const c1 = columnNumber(m[3]);
    const r1 = Number(m[4]);
    const c2 = m[5] === undefined ? c1 : columnNumber(m[5]);
    const r2 = m[6] === undefined ? r1 : Number(m[6]);
    if (r1 < 1 || r2 < 1) return null;
    return new Address(sheet, Math.min(r1, r2), Math.min(c1, c2), Math.max(r1, r2), Math.max(c1, c2));
  }

  get height(): number {
    return this.r2 - this.r1 + 1;
  }

  get width(): number {
    return this.c2 - this.c1 + 1;
  }

  get isCell(): boolean {
    return this.r1 === this.r2 && this.c1 === this.c2;
  }

  /** Sheet names compare case-insensitively, as in Sheets. */
  get sheetKey(): string {
    return asciiUpper(this.sheet);
  }
}
