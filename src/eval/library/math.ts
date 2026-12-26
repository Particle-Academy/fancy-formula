/**
 * Math and statistical functions.
 *
 * Aggregates follow HYPOTHESIS H-12: inside a REFERENCE (or an array) they read
 * numbers only, skipping text, booleans and empties; a LITERAL argument is
 * coerced (`SUM(1,"2",TRUE)` is 4).
 */
import { finite, roundTo, snap, type RoundMode } from "../../decimal";
import { wholePower } from "../../power";
import type { TraceCriteria } from "../../types";
import { Matrix } from "../../value/matrix";
import { BLANK, compareNumbers, ErrorValue, parseNumber, toNumber } from "../../value/values";
import { asMatrix, scalarOf, type Arg } from "../args";
import { Criteria } from "../criteria";
import type { Evaluator } from "../evaluator";
import type { Eager } from "./index";

type Num = number | ErrorValue;

const settle = (x: number, detail = "The result is too large."): Num => finite(x) ?? ErrorValue.num(detail);

// ---------------------------------------------------------------- operators

export function arithmetic(op: string, x: number, y: number): Num {
  switch (op) {
    case "+":
      // NO near-zero snap: captured F-0034, =(0.1+0.2)-0.3=0, is FALSE.
      return settle(x + y);
    case "-":
      return settle(x - y);
    case "*":
      return settle(x * y);
    case "/":
      return y === 0 ? ErrorValue.div0() : settle(x / y);
    default:
      return power(x, y);
  }
}

export function power(x: number, y: number): Num {
  if (x === 0 && y === 0) return 1; // HYPOTHESIS H-32
  if (x === 0 && y < 0) return ErrorValue.num("Zero to a negative power."); // captured, E-0119
  if (x < 0 && y !== Math.floor(y)) {
    // An odd root of a negative number is real (captured, E-0117: POWER(-8,1/3)
    // is -2); any other fractional power is #NUM!.
    const root = snap(1 / y);
    if (root === Math.floor(root) && Math.abs(root) % 2 === 1) return settle(-((-x) ** y));
    return ErrorValue.num("A negative number to a fractional power.");
  }
  // A whole power is exact arithmetic, the same on every engine; only a
  // fractional one is libm's (SPEC.md section 6, item 5).
  if (x !== 0 && Number.isFinite(x) && Number.isInteger(y)) return settle(wholePower(x, y));
  return settle(x ** y);
}

// --------------------------------------------------------------- aggregates

type Aggregate = "sum" | "average" | "product" | "min" | "max";

/** The numbers an aggregate reads, or the first error in argument order (H-20). */
function numbers(e: Evaluator, args: Arg[]): number[] | ErrorValue {
  const out: number[] = [];
  for (const arg of args) {
    if (arg instanceof Matrix) {
      e.budget.step(arg.size);
      for (const cell of arg.cells()) {
        if (cell instanceof ErrorValue) return cell;
        if (typeof cell === "number") out.push(cell);
      }
      continue;
    }
    const x = toNumber(arg ?? BLANK);
    if (x instanceof ErrorValue) return x;
    out.push(x);
  }
  return out;
}

function reduce(xs: number[], kind: Aggregate): Num {
  if (xs.length === 0) return kind === "average" ? ErrorValue.div0("AVERAGE of no numbers.") : 0;
  switch (kind) {
    case "product":
      return settle(xs.reduce((p, x) => p * x, 1));
    // Not Math.min(...xs): a large range is more arguments than a call takes.
    case "min":
      return xs.reduce((a, b) => (b < a ? b : a));
    case "max":
      return xs.reduce((a, b) => (b > a ? b : a));
    default: {
      let sum = 0;
      for (const x of xs) {
        sum += x;
        if (!Number.isFinite(sum)) return settle(sum);
      }
      return kind === "sum" ? settle(sum) : settle(sum / xs.length, "");
    }
  }
}

export const aggregate =
  (kind: Aggregate): Eager =>
  (e, args) => {
    const xs = numbers(e, args);
    return xs instanceof ErrorValue ? xs : reduce(xs, kind);
  };

/** COUNT: numbers in references; numbers, numeric text and booleans as literals. Errors are skipped. */
export const count: Eager = (e, args) => {
  let n = 0;
  for (const arg of args) {
    if (arg instanceof Matrix) {
      e.budget.step(arg.size);
      for (const cell of arg.cells()) if (typeof cell === "number") n++;
    } else if (
      typeof arg === "number" ||
      typeof arg === "boolean" ||
      (typeof arg === "string" && parseNumber(arg) !== null)
    ) {
      n++;
    }
  }
  return n;
};

/** COUNTA: every non-empty value; a literal "" counts. */
export const countA: Eager = (e, args) => {
  let n = 0;
  for (const arg of args) {
    if (arg instanceof Matrix) {
      e.budget.step(arg.size);
      for (const cell of arg.cells()) if (cell !== BLANK) n++;
    } else if (arg !== null) n++;
  }
  return n;
};

/**
 * SUMPRODUCT: arrays of one shape, multiplied element-wise and summed.
 * Non-numbers count as 0; arrays of different sizes are #VALUE! (H-33).
 */
export const sumProduct: Eager = (e, args) => {
  const blocks = args.map(asMatrix);
  const { height, width } = blocks[0];
  if (blocks.some((m) => m.height !== height || m.width !== width)) {
    return ErrorValue.value("SUMPRODUCT needs arrays of the same size.");
  }
  e.budget.step(height * width * blocks.length);
  let sum = 0;
  for (let r = 0; r < height; r++) {
    for (let c = 0; c < width; c++) {
      let product = 1;
      for (const m of blocks) {
        const cell = m.at(r, c);
        if (cell instanceof ErrorValue) return cell;
        product *= typeof cell === "number" ? cell : 0;
      }
      sum += product;
      if (!Number.isFinite(sum)) return settle(sum);
    }
  }
  return settle(sum);
};

// ----------------------------------------------------------------- criteria

/** Most matched rows a trace step lists. */
const MAX_TRACED_ROWS = 1000;

/** Positions in `range` matching the criteria, 1-based and row-major. */
function matching(e: Evaluator, range: Matrix, criteria: Criteria): number[] {
  e.budget.step(range.size);
  const rows: number[] = [];
  let i = 0;
  for (const cell of range.cells()) {
    i++;
    if (criteria.matches(cell)) rows.push(i);
  }
  return rows;
}

function criteriaTrace(e: Evaluator, criteria: Criteria, rows: number[]): TraceCriteria {
  if (rows.length > MAX_TRACED_ROWS) e.truncate();
  return criteria.trace(rows.slice(0, MAX_TRACED_ROWS));
}

const criteriaFrom = (e: Evaluator, arg: Arg | undefined): Criteria | ErrorValue =>
  Criteria.from(scalarOf(arg), e.budget.checkTime);

/** SUMIF / AVERAGEIF(range, criteria, [values]). */
export const sumIf =
  (kind: "sum" | "average"): Eager =>
  (e, args) => {
    const range = asMatrix(args[0]);
    const criteria = criteriaFrom(e, args[1]);
    if (criteria instanceof ErrorValue) return criteria;
    // Sheets resizes the values range to the criteria range, from its top-left.
    const values =
      args[2] === undefined || args[2] === null
        ? range
        : asMatrix(args[2]).slice(0, 0, range.height, range.width);
    const rows = matching(e, range, criteria);
    e.detail({ criteria: [criteriaTrace(e, criteria, rows)] });
    return sumRows(values, rows, kind);
  };

/** Reduce the cells at 1-based row-major positions. */
function sumRows(values: Matrix, rows: number[], kind: Aggregate): Num {
  const xs: number[] = [];
  const { width } = values;
  for (const i of rows) {
    const cell = values.at(Math.floor((i - 1) / width), (i - 1) % width);
    if (cell instanceof ErrorValue) return cell;
    if (typeof cell === "number") xs.push(cell);
  }
  return reduce(xs, kind);
}

/** (range, criteria) pairs, every range the same shape: the rows matching ALL of them. */
function multiCriteria(e: Evaluator, pairs: Arg[]): { rows: number[]; shape: Matrix } | ErrorValue {
  const traces: TraceCriteria[] = [];
  const shape = asMatrix(pairs[0]);
  let matched: number[] | null = null;
  for (let k = 0; k + 1 < pairs.length; k += 2) {
    const range = asMatrix(pairs[k]);
    if (range.height !== shape.height || range.width !== shape.width) {
      return ErrorValue.value("Every criteria range must be the same size.");
    }
    const criteria = criteriaFrom(e, pairs[k + 1]);
    if (criteria instanceof ErrorValue) return criteria;
    const rows = matching(e, range, criteria);
    traces.push(criteriaTrace(e, criteria, rows));
    const here: ReadonlySet<number> = new Set(rows);
    matched = matched === null ? rows : matched.filter((row) => here.has(row));
  }
  e.detail({ criteria: traces });
  return { rows: matched ?? [], shape };
}

export const countIfs: Eager = (e, args) => {
  const result = multiCriteria(e, args);
  return result instanceof ErrorValue ? result : result.rows.length;
};

export const reductionIfs = (kind: Aggregate): Eager => (e, args) => {
  const values = asMatrix(args[0]);
  const result = multiCriteria(e, args.slice(1));
  if (result instanceof ErrorValue) return result;
  const { rows, shape } = result;
  return values.height !== shape.height || values.width !== shape.width
    ? ErrorValue.value(`${kind.toUpperCase()}IFS needs its sum range the same size as the criteria ranges.`)
    : sumRows(values, rows, kind);
};

export const sumIfs: Eager = reductionIfs("sum");

export const countBlank: Eager = (e, args) => {
  const values = asMatrix(args[0]);
  e.budget.step(values.size);
  let count = 0;
  for (const value of values.cells()) if (value === BLANK || value === "") count++;
  return count;
};

/** Sorting has a deterministic n*ceil(log2(n)) work charge before the sort. */
export const orderStatistic = (kind: "median" | "large" | "small"): Eager => (e, args) => {
  const xs = numbers(e, kind === "median" ? args : [args[0]]);
  if (xs instanceof ErrorValue) return xs;
  const count = xs.length;
  if (count === 0) return ErrorValue.num("The array contains no numbers.");
  const rank = kind === "median" ? 1 : e.integer(args[1]);
  if (rank instanceof ErrorValue) return rank;
  if (rank < 1 || rank > count) return ErrorValue.num("The rank is outside the numeric array.");
  let levels = 0;
  for (let remaining = count - 1; remaining > 0; remaining = Math.floor(remaining / 2)) levels++;
  e.budget.step(count * levels);
  xs.sort((a, b) => a - b);
  if (kind !== "median") return xs[kind === "large" ? count - rank : rank - 1];
  const middle = Math.floor(count / 2);
  if (count % 2 === 1) return xs[middle];
  const sum = xs[middle - 1] + xs[middle];
  return settle(Number.isFinite(sum) ? sum / 2 : xs[middle - 1] / 2 + xs[middle] / 2);
};

// ----------------------------------------------------------------- rounding

/** ROUND, ROUNDUP, ROUNDDOWN, TRUNC: the decimal-string algorithm (H-05). */
export const rounding =
  (mode: RoundMode): Eager =>
  (e, args) => {
    const x = e.number(args[0]);
    if (x instanceof ErrorValue) return x;
    const places = e.integer(args[1]);
    if (places instanceof ErrorValue) return places;
    // The largest doubles round UP out of range at 15 digits.
    return settle(roundTo(x, Math.max(-308, Math.min(308, places)), mode));
  };

/** MROUND(n, m): n/m rounded half away from zero, times m; mixed signs are #NUM!. */
export const mround: Eager = binary((n, m) => {
  if (m === 0 || n === 0) return 0;
  if (n > 0 !== m > 0) return ErrorValue.num("MROUND needs a number and a multiple of the same sign.");
  const quotient = settle(n / m);
  return quotient instanceof ErrorValue ? quotient : settle(snap(roundTo(quotient, 0) * m));
});

/**
 * CEILING / FLOOR(value, [factor = 1]). A negative value with a positive factor
 * rounds toward +infinity / -infinity; a positive value with a negative factor
 * is #NUM! (H-30). The quotient is snapped to 15 digits first, so
 * FLOOR(1.58, 0.1) is 1.5.
 */
export const ceilingFloor =
  (name: "CEILING" | "FLOOR"): Eager =>
  (e, args) => {
    const x = e.number(args[0]);
    if (x instanceof ErrorValue) return x;
    const factor = e.number(args[1], 1);
    if (factor instanceof ErrorValue) return factor;
    if (factor === 0 || x === 0) return 0;
    if (x > 0 && factor < 0) return ErrorValue.num(`${name} of a positive number needs a positive factor.`);
    const quotient = snap(x / factor);
    return settle(snap((name === "CEILING" ? Math.ceil(quotient) : Math.floor(quotient)) * factor));
  };

/** The MATH forms use an absolute factor and invert negative rounding for a nonzero mode. */
export const mathCeilingFloor = (ceiling: boolean): Eager => (e, args) => {
  const x = e.number(args[0]);
  if (x instanceof ErrorValue) return x;
  const factorValue = e.number(args[1], 1);
  if (factorValue instanceof ErrorValue) return factorValue;
  const mode = e.number(args[2]);
  if (mode instanceof ErrorValue) return mode;
  const factor = Math.abs(factorValue);
  if (x === 0 || factor === 0) return 0;
  const quotient = settle(x / factor);
  if (quotient instanceof ErrorValue) return quotient;
  const q = snap(quotient);
  const up = ceiling !== (x < 0 && mode !== 0);
  return settle(snap((up ? Math.ceil(q) : Math.floor(q)) * factor));
};

export const quotient: Eager = binary((x, y) => {
  if (y === 0) return ErrorValue.div0();
  const q = settle(x / y);
  return q instanceof ErrorValue ? q : Math.trunc(q);
});

/** INT: down to the integer below, on the 15-digit value. */
export const int: Eager = (e, args) => {
  const x = e.number(args[0]);
  return x instanceof ErrorValue ? x : settle(roundTo(x, 0, x < 0 ? "up" : "down"));
};

export function unary(f: (x: number) => Num): Eager {
  return (e, args) => {
    const x = e.number(args[0]);
    if (x instanceof ErrorValue) return x;
    const y = f(x);
    return y instanceof ErrorValue ? y : settle(y, "");
  };
}

export function binary(f: (x: number, y: number) => Num): Eager {
  return (e, args) => {
    const x = e.number(args[0]);
    if (x instanceof ErrorValue) return x;
    const y = e.number(args[1]);
    return y instanceof ErrorValue ? y : f(x, y);
  };
}

/**
 * MOD takes the sign of the DIVISOR (H-29): a - b * floor(a / b), with the
 * quotient at 15 digits. A remainder that is zero at 15 digits is 0 (captured,
 * F-0015: MOD(0.3, 0.1) is 0).
 */
export function mod(x: number, y: number): Num {
  if (y === 0) return ErrorValue.div0("MOD by zero.");
  const product = y * Math.floor(snap(x / y));
  return compareNumbers(x, product) === 0 ? 0 : settle(x - product, "");
}
