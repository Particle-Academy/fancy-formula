/** How a function reads its evaluated arguments. */
import { Matrix } from "../value/matrix";
import { BLANK, type Scalar, type Value } from "../value/values";

/** An evaluated argument; null for an EMPTY one (`INDEX(r,,1)`). */
export type Arg = Value | null;

export function asMatrix(v: Arg | undefined): Matrix {
  return v instanceof Matrix ? v : Matrix.scalar(v ?? BLANK);
}

/** One scalar: a block's first cell; BLANK for an empty or omitted argument. */
export function scalarOf(v: Arg | undefined): Scalar {
  return v instanceof Matrix ? v.first() : (v ?? BLANK);
}

/** Every scalar in an argument, row-major. */
export function scalarsOf(v: Arg): Iterable<Scalar> {
  return v instanceof Matrix ? v.cells() : [scalarOf(v) as Scalar];
}
