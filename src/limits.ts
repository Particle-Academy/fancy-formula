/**
 * The budgets of SPEC.md section 12. Host-built: a request may only TIGHTEN
 * them (the stricter value wins), and nothing may exceed a hard ceiling.
 */
const TABLE = {
  maxFormulaBytes: [8192, 65536],
  maxDepth: [64, 256],
  maxFormulas: [500, 5000],
  maxRangeCells: [100000, 1000000],
  maxInputCells: [1000000, 5000000],
  maxArrayCells: [100000, 1000000],
  maxLambdaDepth: [64, 256],
  maxSteps: [1000000, 50000000],
  maxTextLength: [50000, 50000],
  wallClockMs: [1000, 30000],
  maxTraceSteps: [10000, 100000],
} as const;

export type LimitName = keyof typeof TABLE;
export type LimitValues = Record<LimitName, number>;

const NAMES = Object.keys(TABLE) as LimitName[];

/** The most cells any request may hold, whatever the host sets. */
export const MAX_INPUT_CELLS = TABLE.maxInputCells[1];

export class Limits {
  readonly #values: Readonly<LimitValues>;

  private constructor(values: LimitValues) {
    this.#values = values;
  }

  static defaults(): Limits {
    return new Limits(Object.fromEntries(NAMES.map((n) => [n, TABLE[n][0]])) as LimitValues);
  }

  /**
   * A host override. Throws a RangeError on an unknown name, a value that is
   * not a whole number from 1, or one above the hard ceiling: a host can loosen
   * a default, never past the ceiling.
   */
  with(values: Partial<LimitValues>): Limits {
    const next = { ...this.#values };
    for (const [name, value] of Object.entries(values)) {
      if (value === undefined) continue;
      if (!Object.hasOwn(TABLE, name)) throw new RangeError(`Unknown limit ${name}.`);
      const ceiling = TABLE[name as LimitName][1];
      if (!Number.isInteger(value) || value < 1 || value > ceiling) {
        throw new RangeError(`${name} must be within 1..${ceiling}.`);
      }
      next[name as LimitName] = value;
    }
    return new Limits(next);
  }

  /**
   * A request's `limits` applied: each one only where it is STRICTER. A value
   * that would loosen a limit is ignored, never honoured.
   */
  tighten(request: Record<string, unknown>): Limits {
    const next = { ...this.#values };
    for (const name of NAMES) {
      const value = Object.hasOwn(request, name) ? request[name] : undefined;
      if (Number.isInteger(value) && (value as number) >= 1 && (value as number) < next[name]) {
        next[name] = value as number;
      }
    }
    return new Limits(next);
  }

  get(name: LimitName): number {
    return this.#values[name];
  }
}
